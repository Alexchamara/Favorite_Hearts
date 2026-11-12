/**
 * Members, from the admin site (docs/ADMIN-PANEL-PLAN.md, phase admin-4).
 *
 *   GET  /api/admin/members?q=            search by name, email, phone, account id, profile name or id, payment reference
 *   GET  /api/admin/members/:userId       one member: account, profiles, checks, reports, sessions (payments: owner)
 *   POST /api/admin/members/:userId/reveal       { field: email | phone } → the full value (logged)
 *   POST /api/admin/members/:userId/suspend      { reason }   both roles, step-up
 *   POST /api/admin/members/:userId/unsuspend    { reason }   both roles, step-up
 *   POST /api/admin/members/:userId/sign-out     { reason }   ends every member-app session
 *   PUT  /api/admin/members/:userId/capacity     { max, reason }   owner, step-up (section 5: more than 3 profiles)
 *   POST /api/admin/members/:userId/ban          { reason, confirm: "BAN" }   owner, step-up
 *
 * Contacts are masked everywhere until revealed one by one; every look at a member is logged. Suspension stops the
 * member and their own profiles but keeps connections, and plan time resumes when it is lifted (decision A5). A ban
 * (decision A6) is the member's account deletion run by the owner: the profile data goes at once under the deletion
 * rules (a profile whose candidate joined passes to the candidate), and the scrambled email and phone stay banned for
 * the retention period (6 months), so the same person cannot sign up again with them.
 */
import { and, eq, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { normalizeEmail, normalizePhone, RETENTION_MONTHS } from '@fh/shared';
import { setActor } from '../../db/actor.ts';
import { session, user } from '../../db/schema/auth.ts';
import { memberAccount } from '../../db/schema/members.ts';
import { fail, isoDate, parse, readJson, withActor, type AppEnv } from '../../http.ts';
import { audit } from '../../lib/audit.ts';
import { hasherFor, signInHashes } from '../../lib/identity-hash.ts';
import { maskContact } from '../../lib/invitation-tokens.ts';
import { log } from '../../lib/log.ts';
import { rows } from '../../lib/profile-view.ts';
import { drainStorageDeletions } from '../../lib/storage-cleanup.ts';
import { PHONE_ONLY_EMAIL_DOMAIN } from '../../messaging/messenger.ts';
import { requireStaff } from '../../middleware/session.ts';

export const members = new Hono<AppEnv>().use(requireStaff('owner', 'backup_reviewer'));

const reasonSchema = z.object({ reason: z.string().trim().min(3).max(300) });
const isOwner = (c: Context<AppEnv>) => c.var.staffRole === 'owner';
const realEmail = (email: string) => (email.endsWith(`@${PHONE_ONLY_EMAIL_DOMAIN}`) ? null : email);

/** The member account at `userId` (never a staff account), or 404. */
async function memberOf(c: Context<AppEnv>, userId: string) {
  const [found] = rows<{
    id: string;
    name: string;
    email: string;
    phone_number: string | null;
    phone_number_verified: boolean | null;
    email_verified: boolean;
    status: 'active' | 'suspended' | 'deleted';
    staff: boolean;
  }>(
    await c.var.deps.db.execute(sql`
      select u.id, u.name, u.email, u.phone_number, u.phone_number_verified, u.email_verified, a.status::text as status,
             exists (select 1 from staff_member s where s.user_id = u.id) as staff
      from auth_user u join member_account a on a.user_id = u.id where u.id = ${userId}`),
  );
  if (!found || found.staff || found.status === 'deleted') fail(404, 'NOT_FOUND', 'api.staff.memberAccountNotFound');
  return found;
}

members.get('/', async (c) => {
  const q = parse(z.string().trim().min(3).max(120), c.req.query('q') ?? '');
  const lower = q.toLowerCase();
  const email = normalizeEmail(q);
  const phone = normalizePhone(q);
  const like = `%${lower.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
  // Payment references are the owner's (section 9): the backup reviewer never searches by them.
  const byPayment = isOwner(c) ? sql`or exists (select 1 from payment_submission s where s.payer_user_id = u.id and (s.reference = ${q} or s.settlement_ref = ${q}))` : sql``;
  const found = rows<{ id: string; name: string; email: string; phone_number: string | null; status: string; created_at: string | Date; profiles: number }>(
    await c.var.deps.db.execute(sql`
      select u.id, u.name, u.email, u.phone_number, a.status::text as status, a.created_at,
             (select count(*)::int from profile p where p.status <> 'deleted'
                and (p.candidate_user_id = u.id or p.created_by_user_id = u.id)) as profiles
      from auth_user u join member_account a on a.user_id = u.id
      where a.status <> 'deleted' and not exists (select 1 from staff_member s where s.user_id = u.id)
        and (lower(u.name) like ${like} or u.email = ${email ?? ''} or u.phone_number = ${phone ?? ''} or u.id = ${q}
             or exists (select 1 from profile p where (p.candidate_user_id = u.id or p.created_by_user_id = u.id) and p.status <> 'deleted'
                          and (p.id::text = ${lower} or lower(p.display_name) like ${like}))
             ${byPayment})
      order by a.created_at desc
      limit 25`),
  );
  await withActor(c, (tx) => audit(c, tx, { action: 'member.searched', entityType: 'account', metadata: { length: q.length, results: found.length } }));
  return c.json({
    members: found.map((m) => ({
      userId: m.id,
      name: m.name || null,
      email: realEmail(m.email) ? maskContact('email', m.email) : null,
      phone: m.phone_number ? maskContact('phone', m.phone_number) : null,
      status: m.status,
      createdAt: isoDate(m.created_at),
      profiles: m.profiles,
    })),
  });
});

members.get('/:userId', async (c) => {
  const person = await memberOf(c, c.req.param('userId'));
  const { db } = c.var.deps;
  const [account] = await db.select().from(memberAccount).where(eq(memberAccount.userId, person.id));
  const profiles = rows<{
    id: string;
    display_name: string | null;
    status: string;
    management: string;
    is_candidate: boolean;
    moderation_hidden_at: string | Date | null;
    suspended_from: string | null;
    suspended_at: string | Date | null;
    suspension_reason: string | null;
    suspended_with_account: boolean;
    first_published_at: string | Date | null;
    photos: number;
    hidden_photos: number;
    open_reports: number;
    plan_id: string | null;
    plan_ends_at: string | Date | null;
  }>(
    await db.execute(sql`
      select p.id, p.display_name, p.status::text as status, p.management::text as management,
             p.candidate_user_id = ${person.id} as is_candidate, p.moderation_hidden_at, p.suspended_from::text as suspended_from,
             p.suspended_at, p.suspension_reason, p.suspended_with_account, p.first_published_at,
             (select count(*)::int from photo ph where ph.profile_id = p.id) as photos,
             (select count(*)::int from photo ph where ph.profile_id = p.id and ph.moderation_status = 'hidden') as hidden_photos,
             (select count(*)::int from report r where r.target_profile_id = p.id and r.status = 'open') as open_reports,
             e.plan_id, e.ends_at as plan_ends_at
      from profile p
      left join lateral (select * from entitlement_event x where x.profile_id = p.id order by x.seq desc limit 1) e
        on e.kind in ('grant', 'replace')
      where p.status <> 'deleted' and (p.candidate_user_id = ${person.id} or p.created_by_user_id = ${person.id}
             or exists (select 1 from profile_manager m where m.profile_id = p.id and m.manager_user_id = ${person.id} and m.revoked_at is null))
      order by p.created_at`),
  );
  const cases = rows<{ id: string; document_type: string; status: string; submitted_at: string | Date; reviewed_at: string | Date | null; decision_reason: string | null }>(
    await db.execute(sql`select id, document_type::text as document_type, status::text as status, submitted_at, reviewed_at, decision_reason
                         from verification_case where subject_user_id = ${person.id} order by submitted_at desc limit 20`),
  );
  const reports = rows<{ id: string; category: string; status: string; created_at: string | Date; made: boolean; target_profile_id: string | null }>(
    await db.execute(sql`
      select r.id, r.category::text as category, r.status::text as status, r.created_at, r.reporter_user_id = ${person.id} as made, r.target_profile_id
      from report r
      where r.reporter_user_id = ${person.id}
         or r.target_profile_id in (select id from profile where candidate_user_id = ${person.id} or created_by_user_id = ${person.id})
      order by r.created_at desc limit 40`),
  );
  const [counts] = rows<{ sessions: number; blocks: number; dismissed_reports: number }>(
    await db.execute(sql`
      select (select count(*)::int from auth_session where user_id = ${person.id} and realm = 'member' and expires_at > now()) as sessions,
             (select count(*)::int from block b where b.revoked_at is null and b.blocker_profile_id in
                (select id from profile where candidate_user_id = ${person.id} or created_by_user_id = ${person.id})) as blocks,
             (select count(*)::int from report where reporter_user_id = ${person.id} and status = 'dismissed') as dismissed_reports`),
  );
  const payments = isOwner(c)
    ? rows<{ id: string; reference: string; status: string; plan_name: string | null; created_at: string | Date }>(
        await db.execute(sql`select id, reference, status::text as status, plan_name, created_at from payment_submission
                             where payer_user_id = ${person.id} order by created_at desc limit 20`),
      )
    : null;
  await withActor(c, (tx) => audit(c, tx, { action: 'member.viewed', entityType: 'account', entityId: person.id }));
  return c.json({
    account: {
      userId: person.id,
      name: person.name || null,
      email: realEmail(person.email) ? maskContact('email', person.email) : null,
      emailVerified: Boolean(realEmail(person.email) && person.email_verified),
      phone: person.phone_number ? maskContact('phone', person.phone_number) : null,
      phoneVerified: Boolean(person.phone_number_verified),
      status: account!.status,
      locale: account!.locale,
      residenceCountry: account!.residenceCountry,
      maxManagedProfiles: account!.maxManagedProfiles,
      suspendedAt: isoDate(account!.suspendedAt),
      suspensionReason: account!.suspensionReason,
      createdAt: account!.createdAt.toISOString(),
      activeSessions: counts!.sessions,
      blocksMade: counts!.blocks,
      dismissedReports: counts!.dismissed_reports,
    },
    profiles: profiles.map((p) => ({
      id: p.id,
      displayName: p.display_name,
      status: p.status,
      management: p.management,
      role: p.is_candidate ? 'candidate' : 'manager',
      hidden: Boolean(p.moderation_hidden_at),
      suspendedFrom: p.suspended_from,
      suspendedAt: isoDate(p.suspended_at),
      suspensionReason: p.suspension_reason,
      suspendedWithAccount: p.suspended_with_account,
      firstPublishedAt: isoDate(p.first_published_at),
      photos: p.photos,
      hiddenPhotos: p.hidden_photos,
      openReports: p.open_reports,
      plan: isOwner(c) && p.plan_id ? { planId: p.plan_id, endsAt: isoDate(p.plan_ends_at) } : null,
    })),
    verification: cases.map((v) => ({
      id: v.id,
      documentType: v.document_type,
      status: v.status,
      submittedAt: isoDate(v.submitted_at),
      reviewedAt: isoDate(v.reviewed_at),
      decisionReason: v.decision_reason,
    })),
    reports: reports.map((r) => ({ id: r.id, category: r.category, status: r.status, createdAt: isoDate(r.created_at), made: r.made, targetProfileId: r.target_profile_id })),
    payments: payments?.map((p) => ({ id: p.id, reference: p.reference, status: p.status, planName: p.plan_name, createdAt: isoDate(p.created_at) })) ?? null,
  });
});

members.post('/:userId/reveal', async (c) => {
  const { field } = parse(z.object({ field: z.enum(['email', 'phone']) }), await readJson(c));
  const person = await memberOf(c, c.req.param('userId'));
  const value = field === 'email' ? realEmail(person.email) : person.phone_number;
  await withActor(c, (tx) => audit(c, tx, { action: 'member.contact_revealed', entityType: 'account', entityId: person.id, metadata: { field } }));
  return c.json({ field, value });
});

members.post('/:userId/suspend', async (c) => {
  const { reason } = parse(reasonSchema, await readJson(c));
  const person = await memberOf(c, c.req.param('userId'));
  const profiles = await withActor(c, async (tx) => {
    const [row] = rows<{ n: number }>(await tx.execute(sql`select app.suspend_account(${person.id}, ${reason}) as n`));
    await audit(c, tx, { action: 'member.suspended', entityType: 'account', entityId: person.id, reason, metadata: { profiles: row!.n } });
    return row!.n;
  });
  return c.json({ status: 'suspended', profiles });
});

members.post('/:userId/unsuspend', async (c) => {
  const { reason } = parse(reasonSchema, await readJson(c));
  const person = await memberOf(c, c.req.param('userId'));
  const profiles = await withActor(c, async (tx) => {
    const [row] = rows<{ n: number }>(await tx.execute(sql`select app.unsuspend_account(${person.id}) as n`));
    await audit(c, tx, { action: 'member.unsuspended', entityType: 'account', entityId: person.id, reason, metadata: { profiles: row!.n } });
    return row!.n;
  });
  return c.json({ status: 'active', profiles });
});

members.post('/:userId/sign-out', async (c) => {
  const { reason } = parse(reasonSchema, await readJson(c));
  const person = await memberOf(c, c.req.param('userId'));
  const ended = await c.var.deps.db
    .delete(session)
    .where(and(eq(session.userId, person.id), eq(session.realm, 'member')))
    .returning({ id: session.id });
  await withActor(c, (tx) => audit(c, tx, { action: 'member.signed_out', entityType: 'account', entityId: person.id, reason, metadata: { sessions: ended.length } }));
  return c.json({ ended: ended.length });
});

members.put('/:userId/capacity', requireStaff('owner'), async (c) => {
  const { max, reason } = parse(reasonSchema.extend({ max: z.number().int().min(1).max(10) }), await readJson(c));
  const person = await memberOf(c, c.req.param('userId'));
  await withActor(c, async (tx) => {
    const [before] = await tx.select({ max: memberAccount.maxManagedProfiles }).from(memberAccount).where(eq(memberAccount.userId, person.id));
    await tx.update(memberAccount).set({ maxManagedProfiles: max }).where(eq(memberAccount.userId, person.id));
    await audit(c, tx, { action: 'member.capacity_changed', entityType: 'account', entityId: person.id, reason, metadata: { before: before?.max, after: max } });
  });
  return c.json({ maxManagedProfiles: max });
});

members.post('/:userId/ban', requireStaff('owner'), async (c) => {
  const { reason } = parse(reasonSchema.extend({ confirm: z.literal('BAN') }), await readJson(c));
  const person = await memberOf(c, c.req.param('userId'));
  const { db, config } = c.var.deps;
  const [identity] = await db.select({ email: user.email, phoneNumber: user.phoneNumber }).from(user).where(eq(user.id, person.id));
  const { emailHash, phoneHash } = signInHashes(hasherFor(config.authSecret), identity!);
  const owner = { userId: c.var.user!.id, role: 'owner' as const };
  // One transaction: suspended (so the deletion records the ban), then the member's own deletion rules, then the
  // owner's audit row. If anything fails, nothing changes.
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`set local role fh_app`);
    await setActor(tx, owner);
    if (person.status === 'active') await tx.execute(sql`select app.suspend_account(${person.id}, ${reason})`);
    await setActor(tx, { userId: person.id, role: 'member' });
    const [row] = rows<{ result: { profilesDeleted: number; profilesHandedOver: number; banned: boolean } }>(
      await tx.execute(sql`select app.delete_account(${emailHash}::text, ${phoneHash}::text, ${RETENTION_MONTHS}::integer) as result`),
    );
    await setActor(tx, owner);
    await audit(c, tx, { action: 'member.banned', entityType: 'account', entityId: person.id, reason, metadata: row!.result });
    return row!.result;
  });
  // Files of the deleted profiles (photos, documents) go straight away; anything that fails is retried by the job.
  await drainStorageDeletions(c.var.deps).catch((err: Error) => log.warn('member.ban_storage_cleanup_failed', { message: err.message }));
  return c.json({ banned: result.banned, profilesDeleted: result.profilesDeleted, profilesHandedOver: result.profilesHandedOver, months: RETENTION_MONTHS });
});
