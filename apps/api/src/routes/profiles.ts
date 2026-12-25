/**
 * The profile a member operates: as the self-managed candidate, as its manager, or as an invited candidate who
 * joined. One per account since 20 Nov 2026 (owner; enforced in drizzle/0026). Everything runs through withActor, so row-level security and the
 * database triggers re-check each rule (drizzle/0003 and 0005).
 */
import { randomUUID } from 'node:crypto';
import { and, count, eq, isNull, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  contactSchema,
  contactUpdateSchema,
  contactValueMessage,
  finishSetupSchema,
  invitationCreateSchema,
  managerPermissionsSchema,
  MAX_SOCIAL_LINKS,
  normalizeContactValue,
  normalizeEmail,
  profileCreateSchema,
  profileUpdateSchema,
  setupMissing,
  socialLinksSchema,
  type FinishSetupResult,
} from '@fh/shared';
import { invitation, privateContact, profile, profileManager } from '../db/schema/members.ts';
import { fail, parse, readJson, withActor, type AppEnv, type Tx } from '../http.ts';
import { audit } from '../lib/audit.ts';
import { issueInvitation } from '../lib/invitations.ts';
import {
  actorRights,
  contactView,
  missingForPublication,
  operatedProfile,
  ownProfileView,
  profilePeople,
  rows,
  type ProfileRow,
} from '../lib/profile-view.ts';
import { requireMember } from '../middleware/session.ts';

export { MAX_INVITATIONS_PER_DAY } from '../lib/invitations.ts';

const uuid = z.uuid();
const idParam = (value: string | undefined) => parse(uuid, value);

export const profiles = new Hono<AppEnv>().use(requireMember);

profiles.get('/', async (c) => {
  const userId = c.var.user!.id;
  const list = await withActor(c, async (tx) => {
    const own = await tx
      .select()
      .from(profile)
      .where(sql`${profile.id} in (select app.operated_profiles())`)
      .orderBy(profile.createdAt);
    return Promise.all(own.map((row) => ownProfileView(tx, row.id, userId)));
  });
  return c.json({ profiles: list });
});

profiles.post('/', async (c) => {
  const input = parse(profileCreateSchema, await readJson(c));
  const userId = c.var.user!.id;
  const id = randomUUID();
  if (input.management === 'manager' && input.candidateEmail && input.candidateEmail === normalizeEmail(c.var.user!.email ?? '')) {
    fail(400, 'VALIDATION', 'api.validation', { candidateEmail: 'validation.candidateEmailIsYours' });
  }
  const view = await withActor(c, async (tx) => {
    // One profile per account (D4): a clear answer first; the database trigger is the guarantee.
    const [existing] = rows<{ n: number }>(await tx.execute(sql`select count(*)::int as n from app.operated_profiles() as p(id) join profile on profile.id = p.id where profile.status <> 'deleted'`));
    if ((existing?.n ?? 0) > 0) fail(409, 'PROFILE_EXISTS', 'api.rule.oneProfile');
    if (input.management === 'self') {
      await tx.insert(profile).values({
        id,
        management: 'self',
        createdByUserId: userId,
        candidateUserId: userId,
        adultDeclaredAt: new Date(),
      });
    } else {
      // The manager's authority declaration is also the candidate's 18+ declaration (§5).
      await tx.insert(profile).values({ id, management: 'manager', createdByUserId: userId, adultDeclaredAt: new Date() });
      await tx.insert(profileManager).values({
        profileId: id,
        managerUserId: userId,
        relationship: input.relationship,
        authorityDeclaredAt: new Date(),
      });
      // The candidate's email: private, not shared, until the candidate joins and decides (owner, 20 Nov 2026).
      if (input.candidateEmail) {
        await tx.insert(privateContact).values({
          profileId: id,
          person: 'candidate',
          kind: 'email',
          value: input.candidateEmail,
          shareWithConnections: false,
        });
      }
    }
    return ownProfileView(tx, id, userId);
  });
  return c.json(view, 201);
});

profiles.get('/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  return c.json(await withActor(c, (tx) => ownProfileView(tx, id, c.var.user!.id)));
});

profiles.patch('/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const { version, caste, adultDeclared, age, ...fields } = parse(profileUpdateSchema, await readJson(c));
  const userId = c.var.user!.id;
  const view = await withActor(c, async (tx) => {
    const row = await operatedProfile(tx, id);
    const rights = await actorRights(tx, id);
    if (!rights.canEdit) {
      fail(
        403,
        'CANNOT_EDIT',
        row.candidateUserId === userId
          ? 'api.profile.takeOverToEdit'
          : 'api.profile.editNotAllowed',
      );
    }
    if (adultDeclared && row.management !== 'self') {
      fail(400, 'VALIDATION', 'api.profile.managerDeclaredAge');
    }
    const updated = await tx
      .update(profile)
      .set({
        ...fields,
        // An age is kept as the birth date that many years ago (owner, 20 Nov 2026), on the same clock as the
        // age filters in discover.ts, so the age shown and searched is exactly the one chosen.
        ...(age !== undefined && { birthDate: sql`(current_date - make_interval(years => ${age}))::date` as unknown as string }),
        ...(caste !== undefined && { caste: caste?.value ?? null, casteConsentedAt: caste ? new Date() : null }),
        ...(adultDeclared && { adultDeclaredAt: new Date() }),
      })
      .where(and(eq(profile.id, id), eq(profile.version, version)))
      .returning({ id: profile.id });
    if (!updated.length) fail(409, 'VERSION_CONFLICT', 'api.profile.versionConflict');
    return ownProfileView(tx, id, userId);
  });
  return c.json(view);
});

/** What stops `row` from being published now, as the error the member sees; nothing when it can be published. */
async function publishProblem(tx: Tx, row: ProfileRow): Promise<(() => never) | null> {
  if (row.status === 'suspended') return () => fail(403, 'SUSPENDED', 'api.profile.suspended');
  const contacts = await tx.select().from(privateContact).where(eq(privateContact.profileId, row.id));
  const missing = missingForPublication(row, contacts);
  if (missing.length) {
    return () =>
      fail(400, 'PROFILE_INCOMPLETE', 'api.profile.incomplete', Object.fromEntries(missing.map((key) => [key, 'validation.required' as const])));
  }
  if (row.candidateObjectionAt) return () => fail(409, 'CANDIDATE_OBJECTED', 'api.profile.candidateObjected');
  const [{ verified } = { verified: false }] = rows<{ verified: boolean }>(
    await tx.execute(sql`select app.publisher_verified(${row.id}) as verified`),
  );
  if (!verified) {
    const publisher = (await profilePeople(tx, row.id)).publisher;
    const phone = !publisher?.phoneVerified;
    const document = publisher?.documentStatus !== 'approved';
    const needs = phone && document ? 'both' : phone ? 'phone' : document ? 'document' : 'verification';
    return () => fail(403, 'VERIFICATION_REQUIRED', `api.publish.${publisher?.isMe ? 'you' : 'manager'}.${needs}`);
  }
  return null;
}

/** Publish (or resume): complete profile, no candidate objection, verified publisher (§5). */
profiles.post('/:id/publish', async (c) => {
  const id = idParam(c.req.param('id'));
  const userId = c.var.user!.id;
  const view = await withActor(c, async (tx) => {
    const row = await operatedProfile(tx, id);
    if (!(await actorRights(tx, id)).canEdit) fail(403, 'CANNOT_EDIT', 'api.profile.cannotPublish');
    const problem = await publishProblem(tx, row);
    if (problem) problem();
    await tx.update(profile).set({ status: 'published' }).where(eq(profile.id, id));
    return ownProfileView(tx, id, userId);
  });
  return c.json(view);
});

/**
 * Step 5 of setting up (owner, 20 Nov 2026): the member confirms the details and goes into the platform. The profile
 * publishes now if it can; otherwise it publishes by itself once the publisher's checks are done (drizzle/0026). A
 * managed profile's candidate is invited at the email given in step 1. Finishing twice is harmless.
 */
profiles.post('/:id/finish-setup', async (c) => {
  const id = idParam(c.req.param('id'));
  parse(finishSetupSchema, await readJson(c));
  const userId = c.var.user!.id;
  const result = await withActor(c, async (tx): Promise<FinishSetupResult> => {
    const row = await operatedProfile(tx, id);
    if (!(await actorRights(tx, id)).canEdit) fail(403, 'CANNOT_EDIT', 'api.profile.cannotPublish');
    if (row.setupCompletedAt) return { profile: await ownProfileView(tx, id, userId), published: row.status === 'published', invitation: 'skipped' };
    if (row.status !== 'draft') fail(409, 'NOT_DRAFT', 'api.finish.notDraft');
    const contacts = await tx.select().from(privateContact).where(eq(privateContact.profileId, id));
    const missing = missingForPublication(row, contacts);
    const steps = setupMissing(row as unknown as Record<string, unknown>);
    const notReady = [...missing, ...steps.essentials, ...steps.story];
    if (notReady.length) {
      fail(400, 'SETUP_INCOMPLETE', 'api.finish.incomplete', Object.fromEntries([...new Set(notReady)].map((key) => [key, 'validation.required' as const])));
    }
    // The publisher's own checks must be done or under way: the phone verified and a document sent.
    const publisher = (await profilePeople(tx, id)).publisher;
    if (publisher?.isMe && (!publisher.phoneVerified || publisher.documentStatus === 'none' || publisher.documentStatus === 'rejected')) {
      fail(403, 'VERIFICATION_REQUIRED', 'api.finish.needsChecks');
    }
    await tx.update(profile).set({ setupCompletedAt: new Date() }).where(eq(profile.id, id));
    let published = false;
    if (!(await publishProblem(tx, row))) {
      await tx.update(profile).set({ status: 'published' }).where(eq(profile.id, id));
      published = true;
    }
    // D2: invite the candidate at the email from step 1, once; a failed send does not undo finishing.
    let invited: FinishSetupResult['invitation'] = 'skipped';
    const email = contacts.find((contact) => contact.person === 'candidate' && contact.kind === 'email');
    if (row.management === 'manager' && !row.candidateUserId && !row.candidateObjectionAt && email) {
      const [sentBefore] = await tx.select({ n: count() }).from(invitation).where(eq(invitation.profileId, id));
      if (!sentBefore?.n) {
        try {
          await tx.transaction((inner) => issueInvitation(c, inner as unknown as Tx, row, { channel: 'email', contact: email.value }));
          invited = 'sent';
        } catch {
          invited = 'failed';
        }
      }
    }
    return { profile: await ownProfileView(tx, id, userId), published, invitation: invited };
  });
  return c.json(result);
});

/** Pause: hidden from discovery at any time (§7). */
profiles.post('/:id/pause', async (c) => {
  const id = idParam(c.req.param('id'));
  const userId = c.var.user!.id;
  const view = await withActor(c, async (tx) => {
    const row = await operatedProfile(tx, id);
    if (!(await actorRights(tx, id)).canEdit) fail(403, 'CANNOT_EDIT', 'api.profile.cannotChange');
    if (row.status !== 'published') fail(409, 'NOT_PUBLISHED', 'api.profile.pauseNotPublished');
    await tx.update(profile).set({ status: 'paused' }).where(eq(profile.id, id));
    return ownProfileView(tx, id, userId);
  });
  return c.json(view);
});

// --- Private contacts ----------------------------------------------------------------------------

profiles.post('/:id/contacts', async (c) => {
  const id = idParam(c.req.param('id'));
  const input = parse(contactSchema, await readJson(c));
  const contact = await withActor(c, async (tx) => {
    const row = await operatedProfile(tx, id);
    if (!(await actorRights(tx, id)).canEdit) fail(403, 'CANNOT_EDIT', 'api.contacts.cannotChange');
    if (input.kind === 'social') {
      const [socials] = await tx
        .select({ n: count() })
        .from(privateContact)
        .where(and(eq(privateContact.profileId, id), eq(privateContact.kind, 'social')));
      if ((socials?.n ?? 0) >= MAX_SOCIAL_LINKS) fail(409, 'TOO_MANY_SOCIALS', 'api.contacts.tooManySocials');
    }
    const [created] = await tx
      .insert(privateContact)
      .values({ profileId: id, ...input })
      .returning();
    return contactView(created!, row.management);
  });
  return c.json(contact, 201);
});

/**
 * What is shared with connections: the candidate decides once they have joined (§4). Social links have one switch for
 * all of them instead (below). The value: whoever can edit the
 * profile corrects it (owner's review notes, 7 Dec 2026); a changed value is no longer verified (the database clears it).
 */
profiles.patch('/:id/contacts/:contactId', async (c) => {
  const id = idParam(c.req.param('id'));
  const contactId = idParam(c.req.param('contactId'));
  const input = parse(contactUpdateSchema, await readJson(c));
  const contact = await withActor(c, async (tx) => {
    const row = await operatedProfile(tx, id);
    const change: { shareWithConnections?: boolean; value?: string } = {};
    if (input.shareWithConnections !== undefined) change.shareWithConnections = input.shareWithConnections;
    const [current] = await tx
      .select({ kind: privateContact.kind, platform: privateContact.platform })
      .from(privateContact)
      .where(and(eq(privateContact.id, contactId), eq(privateContact.profileId, id)));
    if (!current) fail(404, 'NOT_FOUND', 'api.contacts.notFound');
    if (current.kind === 'social' && input.shareWithConnections !== undefined) fail(409, 'SOCIAL_SWITCH', 'api.contacts.socialSwitch');
    if (input.value !== undefined) {
      if (!(await actorRights(tx, id)).canEdit) fail(403, 'CANNOT_EDIT', 'api.contacts.cannotChange');
      const value = normalizeContactValue(current.kind, current.platform, input.value);
      if (!value) fail(400, 'VALIDATION', 'api.validation', { value: contactValueMessage(current.kind) });
      change.value = value;
    }
    const [updated] = await tx
      .update(privateContact)
      .set(change)
      .where(and(eq(privateContact.id, contactId), eq(privateContact.profileId, id)))
      .returning();
    if (!updated) fail(404, 'NOT_FOUND', 'api.contacts.notFound');
    return contactView(updated, row.management);
  });
  return c.json(contact);
});

profiles.delete('/:id/contacts/:contactId', async (c) => {
  const id = idParam(c.req.param('id'));
  const contactId = idParam(c.req.param('contactId'));
  await withActor(c, async (tx) => {
    await operatedProfile(tx, id);
    if (!(await actorRights(tx, id)).canEdit) fail(403, 'CANNOT_EDIT', 'api.contacts.cannotChange');
    const removed = await tx
      .delete(privateContact)
      .where(and(eq(privateContact.id, contactId), eq(privateContact.profileId, id)))
      .returning({ id: privateContact.id });
    if (!removed.length) fail(404, 'NOT_FOUND', 'api.contacts.notFound');
  });
  return c.body(null, 204);
});

/**
 * "Show my social media links to mutual connections" (owner, 25 Dec 2026): on shows them to every mutual connection, now
 * and later; off hides them from all, at once. The database decides who may, and logs each change.
 */
profiles.patch('/:id/social-links', async (c) => {
  const id = idParam(c.req.param('id'));
  const input = parse(socialLinksSchema, await readJson(c));
  const view = await withActor(c, async (tx) => {
    await operatedProfile(tx, id);
    await tx.execute(sql`select app.set_social_links_shown(${id}, ${input.showSocialLinks})`);
    return ownProfileView(tx, id, c.var.user!.id);
  });
  return c.json(view);
});

// --- The joined candidate's controls (§5) -------------------------------------------------------

/** The candidate switches the manager's photo uploads; takes effect on the manager's next request (spec I07). */
profiles.patch('/:id/manager', async (c) => {
  const id = idParam(c.req.param('id'));
  const input = parse(managerPermissionsSchema, await readJson(c));
  const userId = c.var.user!.id;
  const view = await withActor(c, async (tx) => {
    const row = await operatedProfile(tx, id);
    if (row.candidateUserId !== userId) fail(403, 'CANDIDATE_ONLY', 'api.candidate.onlyPermissions');
    const updated = await tx
      .update(profileManager)
      .set(input)
      .where(and(eq(profileManager.profileId, id), isNull(profileManager.revokedAt)))
      .returning({ id: profileManager.id });
    if (!updated.length) fail(404, 'NO_MANAGER', 'api.candidate.noManager');
    return ownProfileView(tx, id, userId);
  });
  return c.json(view);
});

async function candidateAction(
  fn: 'candidate_take_over' | 'candidate_withdraw_consent' | 'candidate_restore_consent',
  c: Context<AppEnv>,
) {
  const id = idParam(c.req.param('id'));
  const userId = c.var.user!.id;
  return withActor(c, async (tx) => {
    await operatedProfile(tx, id);
    const [{ result } = { result: { status: 'forbidden' } }] = rows<{ result: { status: string } }>(
      await tx.execute(sql`select app.${sql.raw(fn)}(${id}) as result`),
    );
    if (result.status === 'forbidden') fail(403, 'CANDIDATE_ONLY', 'api.candidate.only');
    if (result.status === 'already_self_managed') fail(409, 'ALREADY_SELF_MANAGED', 'api.candidate.alreadySelfManaged');
    if (result.status === 'ownership_request_needed') fail(409, 'OWNERSHIP_REQUEST_NEEDED', 'api.rule.ownershipRequestNeeded');
    return ownProfileView(tx, id, userId);
  });
}

/**
 * Removing the manager: the manager loses all access now and the profile pauses. It becomes the candidate's, for free
 * (pricing v1.1), as soon as their phone, selfie and identity document are approved: at once if they already are. The
 * plan and its Boosts stay on it.
 */
profiles.post('/:id/take-over', async (c) => c.json(await candidateAction('candidate_take_over', c)));
/** One-click takedown: hidden at once, and only the candidate can lift it (spec I06). */
profiles.post('/:id/withdraw-consent', async (c) => c.json(await candidateAction('candidate_withdraw_consent', c)));
/** Consent is not simply restored (owner, 2 Dec 2026): answers OWNERSHIP_REQUEST_NEEDED. */
profiles.post('/:id/restore-consent', async (c) => c.json(await candidateAction('candidate_restore_consent', c)));
/** The candidate asks for the profile after withdrawing consent; it passes to them as after removing the manager. */
profiles.post('/:id/ownership-request', async (c) => {
  const id = idParam(c.req.param('id'));
  const userId = c.var.user!.id;
  const view = await withActor(c, async (tx) => {
    await operatedProfile(tx, id);
    await tx.execute(sql`select app.request_ownership(${id})`);
    return ownProfileView(tx, id, userId);
  });
  return c.json(view, 201);
});

// --- Deleting a profile and handing it over (section 8; owner decision 30 Oct 2026: the candidate decides) -------

/* There is no separate profile deletion (owner, 2 Dec 2026): "Delete account" (routes/account.ts) removes the
   account and its profile, and hands a joined candidate's profile to them. */

/** The manager steps away; the candidate, who has joined, runs the profile alone from now on (as after a takeover). */
profiles.post('/:id/hand-over', async (c) => {
  const id = idParam(c.req.param('id'));
  await withActor(c, async (tx) => {
    await operatedProfile(tx, id);
    const [row] = rows<{ result: { profileStatus: string } }>(await tx.execute(sql`select app.hand_over_profile(${id}) as result`));
    await audit(c, tx, { action: 'profile.handed_over', entityType: 'profile', entityId: id, metadata: row!.result });
  });
  return c.body(null, 204);
});

// --- Invitations, manager side (§5) ---------------------------------------------------------------

profiles.post('/:id/invitations', async (c) => {
  const id = idParam(c.req.param('id'));
  const input = parse(invitationCreateSchema, await readJson(c));
  const sent = await withActor(c, async (tx) => issueInvitation(c, tx, await operatedProfile(tx, id), input));
  return c.json(sent, 201);
});
