/**
 * Stage 3 flows through the real HTTP API, as separate signed-in members: discovery for verified members,
 * requests with plan limits and the 7-day wait, the sender blur, connections and what they share (and the
 * log of it), blocks, reports with thresholds and staff review, photos with blurred copies, and "engaged or
 * married". Plans are granted directly in the database: buying one arrives in Stage 4.
 */
import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import sharp from 'sharp';
import { entitlementEvent } from '../src/db/schema/billing.ts';
import { connection, disclosureEvent, interest, quotaLedger } from '../src/db/schema/connections.ts';
import { profile } from '../src/db/schema/members.ts';
import { auditEvent } from '../src/db/schema/operations.ts';
import { ageFrom } from '../src/lib/member-view.ts';
import { Client, createTestApp, staffBrowser, type AdminClient, type Res } from './harness.ts';

let t: Awaited<ReturnType<typeof createTestApp>>;
let reviewer: AdminClient;
let image: Buffer;

const ok = (res: Res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body;
};
const rejected = (res: Res, status: number, code: string) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.code, code);
};
const days = (n: number) => new Date(Date.now() + n * 86_400_000);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

let phoneSeq = 100;
const nextPhone = () => `+9477123${String(phoneSeq++).padStart(4, '0')}`;

const base = {
  countryCode: 'LK',
  city: 'Colombo',
  occupation: 'Engineer',
  education: 'BSc',
  maritalStatus: 'never_married',
  bio: 'Kind, steady and close to family; looking for an honest shared future.',
};

type Member = { client: Client; profileId: string };

async function verifiedClient(email: string, name: string): Promise<Client> {
  const client = await t.client().signIn(email, name);
  ok(await client.verifyPhone(nextPhone()));
  const submitted = ok(await client.sendDocument(), 201);
  ok(await reviewer.post(`/api/admin/staff/verification/${submitted.id}/decision`, { decision: 'approved' }));
  return client;
}

async function publishedMember(email: string, name: string, fields: Record<string, unknown>): Promise<Member> {
  const client = await verifiedClient(email, name);
  const created = ok(await client.post('/api/v1/profiles', { management: 'self', adultDeclared: true }), 201);
  ok(await client.patch(`/api/v1/profiles/${created.id}`, { version: created.version, ...base, displayName: name, ...fields }));
  ok(await client.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'phone', value: nextPhone() }), 201);
  ok(await client.post(`/api/v1/profiles/${created.id}/publish`));
  return { client, profileId: created.id };
}

/** Plans are bought in Stage 4; here the owner's grant is written directly. */
async function grant(profileId: string, planId = 'starter_1m', startsAt = days(-1)) {
  await t.db.insert(entitlementEvent).values({ profileId, kind: 'grant', planId, startsAt, endsAt: days(29) });
}

const send = (from: Member, to: Member, key?: string) =>
  from.client.post(`/api/v1/profiles/${from.profileId}/interests`, {
    receiverProfileId: to.profileId,
    confirmSharing: true,
    ...(key ? { idempotencyKey: key } : {}),
  });

const discoverIds = async (who: Member, query = '') => (ok(await who.client.get(`/api/v1/discover${query}`)).profiles as { id: string }[]).map((p) => p.id);

/** Earlier sends, written directly: `count` closed requests charged at `chargedAt`. Returns a clean-up. */
async function pastSends(from: Member, to: Member, count: number, chargedAt: Date) {
  const made = await t.db
    .insert(interest)
    .values(
      Array.from({ length: count }, () => ({
        senderProfileId: from.profileId,
        receiverProfileId: to.profileId,
        status: 'declined' as const,
        shareConsentVersion: 'sharing-v1',
        createdAt: chargedAt,
        respondedAt: days(-60),
      })),
    )
    .returning({ id: interest.id });
  await t.db.insert(quotaLedger).values(made.map((m) => ({ profileId: from.profileId, interestId: m.id, chargedAt })));
  return () => t.db.delete(interest).where(inArray(interest.id, made.map((m) => m.id)));
}

let amal: Member; // man, Starter plan
let bina: Member; // woman, Premium plan, parents' names on the profile
let chathu: Member; // woman, no plan at first, caste shared with consent
let esha: Member; // woman, no plan at first
let fara: Member; // woman, reported in the threshold test
let dilan: Client; // signed in, never verified

before(async () => {
  t = await createTestApp();
  image = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#c9b8a6' } }).jpeg().toBuffer();
  reviewer = await staffBrowser(t, 'reviewer@favoritehearts.test', 'backup_reviewer');

  amal = await publishedMember('amal@example.test', 'Amal', { gender: 'man', birthDate: '1993-05-10', heightCm: 175, occupation: 'Boat builder' });
  bina = await publishedMember('bina@example.test', 'Bina', {
    gender: 'woman',
    birthDate: '1996-08-21',
    heightCm: 160,
    motherName: 'Kamala',
    fatherName: 'Sunil',
    motherOccupation: 'Teacher',
    fatherOccupation: 'Doctor',
  });
  chathu = await publishedMember('chathu@example.test', 'Chathu', {
    gender: 'woman',
    birthDate: '1990-01-15',
    heightCm: 165,
    caste: { value: 'Govigama', residenceCountry: 'LK', consent: true },
  });
  esha = await publishedMember('esha@example.test', 'Esha', { gender: 'woman', birthDate: '1998-11-30', heightCm: 158 });
  fara = await publishedMember('fara@example.test', 'Fara', { gender: 'woman', birthDate: '1997-02-02', heightCm: 162 });
  await grant(amal.profileId);
  await grant(bina.profileId, 'premium_3m');
  dilan = await t.client().signIn('dilan@example.test', 'Dilan');
});

describe('discovery (owner decision 12 Nov 2026: every signed-in member browses; sections 1, 6)', () => {
  test('visitors cannot browse; unverified members can, but cannot publish, request or report', async () => {
    rejected(await t.client().get('/api/v1/discover'), 401, 'UNAUTHENTICATED');
    rejected(await t.client().get(`/api/v1/profiles/${amal.profileId}/interests`), 401, 'UNAUTHENTICATED');
    const page = ok(await dilan.get('/api/v1/discover'));
    assert.ok(page.profiles.some((card: { id: string }) => card.id === bina.profileId), 'an unverified member sees published profiles');
    ok(await dilan.get(`/api/v1/discover/${bina.profileId}`));
    const draft = ok(await dilan.get('/api/v1/profiles')).profiles[0] ?? ok(await dilan.post('/api/v1/profiles', { management: 'self', adultDeclared: true }), 201);
    const request = await dilan.post(`/api/v1/profiles/${draft.id}/interests`, { receiverProfileId: bina.profileId, confirmSharing: true });
    assert.ok(request.status >= 400, `no request from an unpublished profile: ${JSON.stringify(request.body)}`);
    rejected(await dilan.post('/api/v1/reports', { reporterProfileId: draft.id, profileId: bina.profileId, category: 'other' }), 403, 'VERIFICATION_REQUIRED');
  });

  test('verified members see published profiles, never their own; filters run on the server', async () => {
    const all = await discoverIds(amal);
    assert.deepEqual(all.sort(), [bina, chathu, esha, fara].map((m) => m.profileId).sort());
    assert.deepEqual(await discoverIds(amal, '?gender=woman&ageMax=30&heightMin=159&heightMax=161'), [bina.profileId]);
    assert.deepEqual(await discoverIds(amal, '?caste=govigama'), [chathu.profileId], 'caste filters match consenting profiles');
    rejected(await amal.client.get('/api/v1/discover?ageMin=40&ageMax=30'), 400, 'VALIDATION');
    rejected(await amal.client.get('/api/v1/discover?cursor=not-a-cursor'), 400, 'VALIDATION');
  });

  test('decision B4: search, sort, location and culture filters run on the server, read-only', async () => {
    // Search matches the first name, city or occupation; % and _ are taken literally.
    assert.deepEqual(await discoverIds(amal, '?q=bin'), [bina.profileId]);
    assert.equal((await discoverIds(amal, '?q=colombo')).length, 4);
    assert.deepEqual(await discoverIds(amal, '?q=%25'), []);
    // Sorts: youngest or oldest first, by name; the default stays newest first.
    const youngest = [esha, fara, bina, chathu].map((m) => m.profileId);
    assert.deepEqual(await discoverIds(amal, '?sort=age_asc'), youngest);
    assert.deepEqual(await discoverIds(amal, '?sort=age_desc'), [...youngest].reverse());
    assert.deepEqual(await discoverIds(amal, '?sort=name'), [bina, chathu, esha, fara].map((m) => m.profileId));
    // Location modes: everyone here lives in Sri Lanka, in Colombo district only if it was given.
    assert.equal((await discoverIds(amal, '?location=sri_lanka')).length, 4);
    assert.deepEqual(await discoverIds(amal, '?location=abroad'), []);
    assert.deepEqual(await discoverIds(amal, '?location=sri_lanka&regions=Kandy,Galle'), []);
    // Culture filters match only what a profile chose to share.
    assert.deepEqual(await discoverIds(amal, '?diet=vegan'), []);
    rejected(await amal.client.get('/api/v1/discover?sort=shared_values'), 400, 'VALIDATION');
    rejected(await amal.client.get('/api/v1/discover?countries=sri'), 400, 'VALIDATION');
    // A page cursor belongs to its sort.
    const nameCursor = Buffer.from(JSON.stringify({ s: 'name', k: 'bina', id: bina.profileId, seed: bina.profileId, b: [] })).toString('base64url');
    assert.deepEqual(await discoverIds(amal, `?sort=name&cursor=${nameCursor}`), [chathu, esha, fara].map((m) => m.profileId));
    rejected(await amal.client.get(`/api/v1/discover?sort=newest&cursor=${nameCursor}`), 400, 'VALIDATION');
  });

  test('cards and profiles carry only the member allowlist; parents’ names wait for a connection', async () => {
    const [card] = ok(await amal.client.get('/api/v1/discover?caste=govigama')).profiles;
    assert.equal(card.age, 36);
    for (const hidden of ['birthDate', 'caste', 'contacts', 'motherName', 'candidateUserId', 'version']) {
      assert.equal(hidden in card, false, `cards never carry ${hidden}`);
    }
    const view = ok(await amal.client.get(`/api/v1/discover/${bina.profileId}?as=${amal.profileId}`));
    assert.equal(view.family.motherOccupation, 'Teacher');
    assert.equal(view.family.motherName, null);
    assert.equal(view.family.namesShown, false);
    assert.equal(view.contacts, null);
    assert.equal(view.contactsHidden, 'not_connected');
    assert.equal(view.relation.canSend, true);
    assert.equal(JSON.stringify(view).includes('Kamala'), false);
    assert.equal(ok(await amal.client.get(`/api/v1/discover/${chathu.profileId}`)).caste, 'Govigama');
    rejected(await amal.client.get(`/api/v1/discover/${amal.profileId}`), 404, 'NOT_FOUND');
  });
});

describe('requests: plan, limits and the 7-day wait (sections 1, 2, 4)', () => {
  test('sending needs a plan and a published profile, never to your own', async () => {
    rejected(await send(chathu, amal), 403, 'PLAN_REQUIRED');
    rejected(await send(amal, amal), 404, 'PROFILE_UNAVAILABLE');
    // Dilan's draft (made in the discovery test above, or here when this test runs alone).
    const draft = ok(await dilan.get('/api/v1/profiles')).profiles[0] ?? ok(await dilan.post('/api/v1/profiles', { management: 'self', adultDeclared: true }), 201);
    rejected(
      await dilan.post(`/api/v1/profiles/${draft.id}/interests`, { receiverProfileId: bina.profileId, confirmSharing: true }),
      409,
      'PROFILE_NOT_PUBLISHED',
    );
    rejected(await amal.client.post(`/api/v1/profiles/${amal.profileId}/interests`, { receiverProfileId: esha.profileId }), 400, 'VALIDATION');
  });

  test('a retry with the same key sends and charges once; a withdrawal starts the 7-day wait', async () => {
    const first = ok(await send(amal, esha, 'retry-key-amal-esha'), 201);
    const again = ok(await send(amal, esha, 'retry-key-amal-esha'), 201);
    assert.equal(again.id, first.id);
    const charges = await t.db.select().from(quotaLedger).where(eq(quotaLedger.interestId, first.id));
    assert.equal(charges.length, 1);
    rejected(await send(amal, esha), 409, 'REQUEST_PENDING');

    // Parallel sends to the same person: exactly one goes through.
    const parallel = await Promise.all([send(amal, chathu), send(amal, chathu), send(amal, chathu)]);
    assert.equal(parallel.filter((r) => r.status === 201).length, 1);
    assert.ok(parallel.filter((r) => r.status !== 201).every((r) => r.body.code === 'REQUEST_PENDING'));

    ok(await amal.client.post(`/api/v1/interests/${first.id}/withdraw`), 204);
    rejected(await amal.client.post(`/api/v1/interests/${first.id}/withdraw`), 409, 'REQUEST_CLOSED');
    rejected(await send(amal, esha), 409, 'REQUEST_COOLDOWN');
    const sent = ok(await amal.client.get(`/api/v1/profiles/${amal.profileId}/interests?box=sent`)).interests;
    const withdrawn = sent.find((i: { id: string }) => i.id === first.id);
    assert.equal(withdrawn.status, 'withdrawn');
    assert.ok(new Date(withdrawn.cooldownUntil).getTime() > Date.now() + 6 * 86_400_000);
    assert.match(withdrawn.cooldownUntil, ISO);

    await t.db.update(interest).set({ respondedAt: days(-8) }).where(eq(interest.id, first.id));
    const resent = ok(await send(amal, esha), 201);
    ok(await amal.client.post(`/api/v1/interests/${resent.id}/withdraw`), 204);
    await t.db.update(interest).set({ respondedAt: days(-8) }).where(eq(interest.id, resent.id));
  });

  test('Starter allows 5 a day and 30 a month; Premium 30 a day', async () => {
    await grant(amal.profileId, 'starter_1m', days(-10)); // a fresh plan: its 30-day block began 10 days ago
    const usage = ok(await amal.client.get(`/api/v1/profiles/${amal.profileId}/plan`));
    assert.equal(usage.active, true);
    assert.equal(usage.daily.cap, 5);
    assert.equal(usage.monthly.cap, 30);

    const today = usage.daily.used as number;
    const cleanToday = await pastSends(amal, fara, 5 - today, new Date());
    rejected(await send(amal, fara), 429, 'DAILY_LIMIT');
    await cleanToday();

    const thisMonth = ok(await amal.client.get(`/api/v1/profiles/${amal.profileId}/plan`)).monthly.used as number;
    const cleanMonth = await pastSends(amal, fara, 30 - thisMonth, days(-2));
    rejected(await send(amal, fara), 429, 'MONTHLY_LIMIT');
    await cleanMonth();

    const premium = ok(await bina.client.get(`/api/v1/profiles/${bina.profileId}/plan`));
    assert.equal(premium.daily.cap, 30);
    assert.equal(premium.monthly, null, 'Premium has no monthly cap');
    const cleanPremium = await pastSends(bina, fara, 30 - (premium.daily.used as number), new Date());
    rejected(await send(bina, fara), 429, 'DAILY_LIMIT');
    await cleanPremium();
  });
});

describe('the sender blur and connections (sections 1, 3, 4)', () => {
  test('without a plan the receiver learns how many are waiting, and nothing about any of them (pricing v1.1)', async () => {
    const received = ok(await chathu.client.get(`/api/v1/profiles/${chathu.profileId}/interests?box=received`));
    assert.deepEqual(received, { identified: false, count: 1 }, 'a number and nothing else');

    // Every answer this member can get about their own profile: no sender, interest, age, occupation or time.
    const [waiting] = await t.db.select().from(interest).where(and(eq(interest.receiverProfileId, chathu.profileId), eq(interest.status, 'pending')));
    const own = `/api/v1/profiles/${chathu.profileId}`;
    const paths = ['', '/interests?box=received', '/interests?box=sent', '/connections', '/history', '/plan', '/shortlist', '/blocks', '/reports'].map((path) => own + path);
    for (const path of ['/api/v1/me', '/api/v1/profiles', ...paths]) {
      const text = JSON.stringify(ok(await chathu.client.get(path)));
      for (const secret of [amal.profileId, 'Amal', 'Boat builder', '1993-05-10', '"senderAge"', waiting!.id, waiting!.createdAt.toISOString()]) {
        assert.equal(text.includes(secret), false, `${path} holds ${secret}`);
      }
    }
    // Knowing an id does not help either: no accepting, no declining, and the sender's own page says nothing about it.
    rejected(await chathu.client.post(`/api/v1/interests/${waiting!.id}/accept`), 403, 'PLAN_REQUIRED');
    rejected(await chathu.client.post(`/api/v1/interests/${waiting!.id}/decline`), 404, 'NOT_FOUND');
    const relation = ok(await chathu.client.get(`/api/v1/discover/${amal.profileId}?as=${chathu.profileId}`)).relation;
    assert.deepEqual([relation.reason, relation.connectionId, relation.latestInterest, relation.cooldownUntil], ['no_plan', null, null, null]);

    await grant(chathu.profileId);
    const identified = ok(await chathu.client.get(`/api/v1/profiles/${chathu.profileId}/interests?box=received`));
    assert.equal(identified.identified, true);
    assert.equal(identified.interests[0].sender.id, amal.profileId);
    ok(await chathu.client.post(`/api/v1/interests/${identified.interests[0].id}/decline`), 204);
    rejected(await send(amal, chathu), 409, 'REQUEST_COOLDOWN');
  });

  test('accepting opens one connection, logs what each side shares, and shows contacts and names', async () => {
    const sent = ok(await send(amal, bina), 201);
    const [one, two] = await Promise.all([
      bina.client.post(`/api/v1/interests/${sent.id}/accept`),
      bina.client.post(`/api/v1/interests/${sent.id}/accept`),
    ]);
    assert.equal(ok(one!).connectionId, ok(two!).connectionId, 'a double click opens one connection');
    const connectionId = one!.body.connectionId as string;
    const logged = await t.db.select().from(disclosureEvent).where(eq(disclosureEvent.connectionId, connectionId));
    const fromBina = logged.find((e) => e.subjectProfileId === bina.profileId)!;
    // Decision D-R1 (7 Dec 2026): the match shares the photos, parents' names and contact details. Social links wait for
    // the profile's switch.
    assert.deepEqual(fromBina.fieldCategories, ['candidate_phone', 'family_names']);
    assert.equal(fromBina.action, 'shared');
    assert.equal(fromBina.policyVersion, 'sharing-v4');
    assert.equal(logged.length, 2);

    const view = ok(await amal.client.get(`/api/v1/discover/${bina.profileId}?as=${amal.profileId}`));
    assert.deepEqual([view.family.motherName, view.family.fatherName, view.family.namesShown], ['Kamala', 'Sunil', true]);
    assert.equal(view.contacts.length, 1, 'contact details at once');
    assert.deepEqual([view.shares.theirs, view.shares.mine, view.shares.mySocialLinks, view.shares.canAsk], ['granted', 'granted', false, true]);
    assert.equal(view.relation.reason, 'connected');

    // Either side can still stop sharing its contact details, and share them again.
    ok(await bina.client.post(`/api/v1/connections/${connectionId}/shares`, { category: 'contact', action: 'withdraw' }));
    assert.deepEqual(ok(await amal.client.get(`/api/v1/discover/${bina.profileId}?as=${amal.profileId}`)).contacts, []);
    ok(await bina.client.post(`/api/v1/connections/${connectionId}/shares`, { category: 'contact', action: 'grant' }));

    // A contact added while connected is logged too.
    ok(await bina.client.post(`/api/v1/profiles/${bina.profileId}/contacts`, { person: 'candidate', kind: 'email', value: 'bina@private.test' }), 201);
    const later = await t.db
      .select()
      .from(disclosureEvent)
      .where(and(eq(disclosureEvent.connectionId, connectionId), eq(disclosureEvent.subjectProfileId, bina.profileId)));
    assert.ok(later.some((e) => e.action === 'shared' && e.fieldCategories.join() === 'candidate_email'));
  });

  const socialsSeen = async (viewer: Member, target: Member) =>
    ((ok(await viewer.client.get(`/api/v1/discover/${target.profileId}?as=${viewer.profileId}`)).contacts ?? []) as { kind: string; value: string }[])
      .filter((contact) => contact.kind === 'social')
      .map((contact) => contact.value);
  const social = (who: Member, showSocialLinks: boolean) => who.client.patch(`/api/v1/profiles/${who.profileId}/social-links`, { showSocialLinks });

  test('one switch shows social links to every mutual connection, at once, and never before both accept', async () => {
    const added = ok(await bina.client.post(`/api/v1/profiles/${bina.profileId}/contacts`, { person: 'candidate', kind: 'social', platform: 'instagram', value: 'bina.s' }), 201);
    assert.equal(ok(await bina.client.get(`/api/v1/profiles/${bina.profileId}`)).showSocialLinks, false, 'off at first');
    assert.deepEqual(await socialsSeen(amal, bina), [], 'off: hidden from a connection');
    assert.equal(ok(await social(bina, true)).showSocialLinks, true);
    assert.deepEqual(await socialsSeen(amal, bina), ['https://instagram.com/bina.s'], 'the connection made before the switch');

    // Chathu has a plan and has asked, but Bina has not accepted: nothing. On acceptance they show without another step.
    const asked = ok(await send(chathu, bina), 201);
    assert.deepEqual(await socialsSeen(chathu, bina), [], 'never before both sides accept');
    const { connectionId } = ok(await bina.client.post(`/api/v1/interests/${asked.id}/accept`));
    assert.deepEqual(await socialsSeen(chathu, bina), ['https://instagram.com/bina.s'], 'a connection made after the switch');
    const [match] = await t.db
      .select()
      .from(disclosureEvent)
      .where(and(eq(disclosureEvent.connectionId, connectionId), eq(disclosureEvent.subjectProfileId, bina.profileId), eq(disclosureEvent.action, 'shared')));
    assert.ok(match!.fieldCategories.includes('candidate_social'), 'the log of the match names them');

    ok(await social(bina, false));
    ok(await social(bina, false));
    assert.deepEqual([await socialsSeen(amal, bina), await socialsSeen(chathu, bina)], [[], []], 'off hides them from all at once');
    // Each change once for the profile and once for each connection; repeating a choice is not a change.
    const changes = await t.db.select().from(disclosureEvent).where(eq(disclosureEvent.subjectProfileId, bina.profileId));
    assert.deepEqual(changes.filter((e) => e.fieldCategories.join() === 'social_links_switch').map((e) => [e.action, e.connectionId, e.policyVersion]), [
      ['shared', null, 'sharing-v4'],
      ['revoked', null, 'sharing-v4'],
    ]);
    assert.equal(changes.filter((e) => e.action === 'revoked' && e.fieldCategories.join() === 'candidate_social').length, 2, 'both connections');

    // No second way in: not one link at a time, not by the old request, not by changing the profile.
    rejected(await bina.client.patch(`/api/v1/profiles/${bina.profileId}/contacts/${added.id}`, { shareWithConnections: false }), 409, 'SOCIAL_SWITCH');
    rejected(await amal.client.post(`/api/v1/connections/${connectionId}/shares`, { category: 'social', action: 'request' }), 400, 'VALIDATION');
    rejected(await amal.client.patch(`/api/v1/profiles/${bina.profileId}/social-links`, { showSocialLinks: true }), 404, 'NOT_FOUND');
    ok(await chathu.client.post(`/api/v1/connections/${connectionId}/end`), 204);
  });

  test('the connections list holds no contact details; opening the profile does, and is logged as a viewing', async () => {
    const viewings = async () =>
      (await t.db.select().from(disclosureEvent).where(and(eq(disclosureEvent.action, 'viewed'), eq(disclosureEvent.recipientProfileId, amal.profileId)))).filter(
        (e) => e.subjectProfileId === bina.profileId,
      );
    await t.db.delete(disclosureEvent).where(eq(disclosureEvent.action, 'viewed'));
    const { connections: list } = ok(await amal.client.get(`/api/v1/profiles/${amal.profileId}/connections`));
    assert.deepEqual([list[0].profileId, list[0].contactsHidden, 'contacts' in list[0]], [bina.profileId, null, false]);
    assert.equal(JSON.stringify(list).includes('bina@private.test'), false);
    // The Compare window gets no contact details and no photos, so it is no viewing.
    const compared = ok(await amal.client.get(`/api/v1/discover/${bina.profileId}?for=compare`));
    assert.deepEqual([compared.contacts, compared.photos, compared.displayName], [null, [], 'Bina']);
    assert.equal((await viewings()).length, 0, 'lists and comparisons are not viewings');

    const open = () => amal.client.get(`/api/v1/discover/${bina.profileId}?as=${amal.profileId}`);
    ok(await open());
    ok(await open());
    const logged = await viewings();
    assert.equal(logged.length, 1, 'the app reloading the page is the same viewing');
    const [amalUser] = await t.db.select({ id: profile.candidateUserId }).from(profile).where(eq(profile.id, amal.profileId));
    assert.deepEqual(
      [logged[0]!.connectionId, logged[0]!.actorUserId, logged[0]!.fieldCategories],
      [list[0].id, amalUser!.id, ['candidate_email', 'candidate_phone']],
      'who, whom, through which connection and which kinds',
    );
    assert.equal(JSON.stringify(logged).includes('bina@private.test'), false, 'never the details themselves');
    // An unblurred gallery is another kind, so a new entry.
    const form = new FormData();
    form.set('file', new File([new Uint8Array(image)], 'photo.jpg', { type: 'image/jpeg' }));
    ok(await bina.client.post(`/api/v1/profiles/${bina.profileId}/photos`, form), 201);
    ok(await open());
    assert.ok((await viewings()).some((e) => e.fieldCategories.includes('gallery')));
    const [added] = ok(await bina.client.get(`/api/v1/profiles/${bina.profileId}/photos`)).photos;
    ok(await bina.client.delete(`/api/v1/profiles/${bina.profileId}/photos/${added.id}`), 204);
  });

  test('when one plan ends only that member loses the details (owner decision 29 Oct 2026, O03)', async () => {
    await t.db.insert(entitlementEvent).values({ profileId: amal.profileId, kind: 'forfeit', reason: 'test: plan ended' });
    const amalView = ok(await amal.client.get(`/api/v1/discover/${bina.profileId}?as=${amal.profileId}`));
    assert.deepEqual([amalView.contacts, amalView.contactsHidden], [null, 'plan_needed']);
    const binaView = ok(await bina.client.get(`/api/v1/discover/${amal.profileId}?as=${bina.profileId}`));
    assert.equal(binaView.contacts.length, 1, 'the paying member still sees them');
    // Pricing v1.1: without a plan the connection stays listed, says it is one, shows no details, and can be ended.
    const before = (await t.db.select().from(disclosureEvent).where(eq(disclosureEvent.action, 'viewed'))).filter((e) => e.recipientProfileId === amal.profileId).length;
    const { connections: list } = ok(await amal.client.get(`/api/v1/profiles/${amal.profileId}/connections`));
    assert.deepEqual([list.length, list[0].profileId, list[0].contactsHidden], [1, bina.profileId, 'plan_needed']);
    assert.deepEqual([amalView.relation.reason, amalView.relation.connectionId], ['connected', list[0].id]);
    ok(await amal.client.get(`/api/v1/discover/${bina.profileId}?as=${amal.profileId}`));
    const after = (await t.db.select().from(disclosureEvent).where(eq(disclosureEvent.action, 'viewed'))).filter((e) => e.recipientProfileId === amal.profileId).length;
    assert.equal(after, before, 'nothing private shown, nothing logged');
  });

  test('ending a connection (here without a plan) hides details both ways, is logged, and starts the 7-day wait', async () => {
    const [active] = ok(await amal.client.get(`/api/v1/profiles/${amal.profileId}/connections`)).connections;
    const revokedBefore = async () =>
      (await t.db.select().from(disclosureEvent).where(and(eq(disclosureEvent.connectionId, active.id), eq(disclosureEvent.action, 'revoked')))).length;
    const before = await revokedBefore();
    ok(await amal.client.post(`/api/v1/connections/${active.id}/end`), 204);
    ok(await amal.client.post(`/api/v1/connections/${active.id}/end`), 204);
    const view = ok(await amal.client.get(`/api/v1/discover/${bina.profileId}?as=${amal.profileId}`));
    assert.deepEqual([view.contacts, view.contactsHidden, view.family.motherName], [null, 'not_connected', null]);
    assert.equal((await revokedBefore()) - before, 2, 'one for each side');
    await grant(amal.profileId);
    const [ended] = await t.db.select().from(connection).where(eq(connection.id, active.id));
    assert.equal(ended?.endReason, 'withdrawn');
    rejected(await send(amal, bina), 409, 'REQUEST_COOLDOWN');
    rejected(await send(bina, amal), 409, 'REQUEST_COOLDOWN');
  });

  test('decision B5: History lists closed requests and ended connections, read-only, newest first', async () => {
    type Item = { kind: string; id: string; direction: string | null; status: string; endReason: string | null; at: string; profile: { id: string } | null };
    const items = ok(await amal.client.get(`/api/v1/profiles/${amal.profileId}/history`)).items as Item[];
    const ended = items.find((item) => item.kind === 'connection')!;
    assert.deepEqual([ended.status, ended.endReason, ended.profile?.id], ['ended', 'withdrawn', bina.profileId]);
    const declined = items.find((item) => item.kind === 'interest' && item.status === 'declined')!;
    assert.deepEqual([declined.direction, declined.profile?.id], ['sent', chathu.profileId]);
    assert.ok(items.some((item) => item.status === 'withdrawn' && item.direction === 'sent'));
    assert.deepEqual(items.map((item) => item.at), [...items.map((item) => item.at)].sort().reverse(), 'newest first');
    // The receiver sees it as received; without a plan nothing in the history names the sender (the database does not
    // even return received requests then), as in the Received tab.
    const chathuHistory = async () => ok(await chathu.client.get(`/api/v1/profiles/${chathu.profileId}/history`)).items as Item[];
    const declinedByChathu = (await chathuHistory()).find((item) => item.status === 'declined')!;
    assert.deepEqual([declinedByChathu.direction, declinedByChathu.profile?.id], ['received', amal.profileId]);
    await t.db.insert(entitlementEvent).values({ profileId: chathu.profileId, kind: 'forfeit', reason: 'test: plan ended' });
    assert.equal(JSON.stringify(await chathuHistory()).includes(amal.profileId), false);
    await grant(chathu.profileId);
    // Only the people who operate a profile may read its history.
    const denied = await chathu.client.get(`/api/v1/profiles/${amal.profileId}/history`);
    assert.ok([403, 404].includes(denied.status), String(denied.status));
  });
});

describe('blocks (sections 4, 7)', () => {
  test('a block hides both profiles from each other and closes open requests; lifting it restores no connection', async () => {
    await grant(esha.profileId);
    const pending = ok(await send(bina, esha), 201);
    const blocked = ok(await esha.client.post(`/api/v1/profiles/${esha.profileId}/blocks`, { profileId: bina.profileId }), 201);
    const [closed] = await t.db.select().from(interest).where(eq(interest.id, pending.id));
    assert.equal(closed?.status, 'declined');
    assert.equal((await discoverIds(bina)).includes(esha.profileId), false);
    assert.equal((await discoverIds(esha)).includes(bina.profileId), false);
    rejected(await bina.client.get(`/api/v1/discover/${esha.profileId}`), 404, 'NOT_FOUND');
    rejected(await send(bina, esha), 404, 'PROFILE_UNAVAILABLE');
    const list = ok(await esha.client.get(`/api/v1/profiles/${esha.profileId}/blocks`)).blocks;
    assert.deepEqual(list.map((b: { displayName: string }) => b.displayName), ['Bina']);
    // Age and place for the card's small text (owner's review notes, 7 Dec 2026); never the birth date itself.
    assert.deepEqual([list[0].age, list[0].city, list[0].countryCode], [ageFrom('1996-08-21'), 'Colombo', 'LK']);
    assert.equal('birthDate' in list[0], false);
    ok(await esha.client.delete(`/api/v1/profiles/${esha.profileId}/blocks/${blocked.id}`), 204);
    assert.equal((await discoverIds(bina)).includes(esha.profileId), true);
    rejected(await send(bina, esha), 409, 'REQUEST_COOLDOWN');
  });
});

describe('photos (sections 6, 7)', () => {
  const upload = (who: Member, file = image) => {
    const form = new FormData();
    form.set('file', new File([new Uint8Array(file)], 'photo.jpg', { type: 'image/jpeg' }));
    return who.client.post(`/api/v1/profiles/${who.profileId}/photos`, form);
  };

  test('the original stays private and members get a separate blurred copy; at most 5', async () => {
    const mine = ok(await upload(fara), 201).photos;
    assert.equal(mine.length, 1);
    assert.equal(mine[0].isCover, true);
    assert.match(mine[0].url, /\/private\/photos\//, 'the owner sees the original');
    assert.equal([...t.files.keys()].filter((k) => k.startsWith('private/photos/') || k.startsWith('derived/photos/')).length, 2);
    const seen = ok(await amal.client.get(`/api/v1/discover/${fara.profileId}`));
    assert.match(seen.photos[0].url, /\/derived\/photos\/.+-blurred/);
    assert.equal(seen.photos[0].blurred, true);
    assert.equal(seen.cover.blurred, true);

    ok(await fara.client.post(`/api/v1/profiles/${fara.profileId}/cover-visibility`, { coverPublic: true }));
    const cover = ok(await amal.client.get(`/api/v1/discover/${fara.profileId}`)).cover;
    assert.match(cover.url, /\/private\/photos\//, 'a cover shown publicly is the original');

    for (let i = 0; i < 4; i += 1) ok(await upload(fara), 201);
    rejected(await upload(fara), 409, 'PHOTO_LIMIT');
    rejected(await upload(amal, Buffer.from('not an image at all')), 400, 'INVALID_PHOTO');

    const five = ok(await fara.client.get(`/api/v1/profiles/${fara.profileId}/photos`)).photos;
    const second = five.find((p: { slot: number }) => p.slot === 1);
    ok(await fara.client.post(`/api/v1/profiles/${fara.profileId}/photos/${second.id}/cover`));
    ok(await fara.client.delete(`/api/v1/profiles/${fara.profileId}/photos/${second.id}`), 204);
    const after = ok(await fara.client.get(`/api/v1/profiles/${fara.profileId}/photos`)).photos;
    assert.equal(after.length, 4);
    assert.equal(after.filter((p: { isCover: boolean }) => p.isCover).length, 1, 'the next photo becomes the cover');
    rejected(await amal.client.delete(`/api/v1/profiles/${fara.profileId}/photos/${after[0].id}`), 404, 'NOT_FOUND');
  });
});

describe('reports and moderation (section 7)', () => {
  const report = (who: Member, target: Member, category: string, photoId?: string) =>
    who.client.post('/api/v1/reports', { reporterProfileId: who.profileId, profileId: target.profileId, category, ...(photoId ? { photoId } : {}) });

  test('a serious category hides the profile at once; staff dismissing it restores it', async () => {
    ok(await report(amal, chathu, 'scam'), 201);
    assert.equal((await discoverIds(esha)).includes(chathu.profileId), false);
    const queue = ok(await reviewer.get('/api/admin/staff/reports')).reports;
    const item = queue.find((r: { target: { profileId: string } }) => r.target.profileId === chathu.profileId);
    assert.deepEqual([item.target.hidden, item.reporter.displayName], [true, 'Amal']);
    const decided = ok(await reviewer.post(`/api/admin/staff/reports/${item.id}/decision`, { decision: 'dismissed', note: 'No sign of a scam.' }));
    assert.equal(decided.contentHidden, false);
    assert.equal((await discoverIds(esha)).includes(chathu.profileId), true);
    const [audited] = await t.db.select().from(auditEvent).where(eq(auditEvent.entityId, item.id));
    assert.equal(audited?.action, 'report.dismissed');
    rejected(await reviewer.post(`/api/admin/staff/reports/${item.id}/decision`, { decision: 'upheld' }), 409, 'ALREADY_DECIDED');
    rejected(await amal.client.get('/api/admin/staff/reports'), 403, 'ADMIN_HEADER_REQUIRED');
  });

  test('other categories need 3 different verified members; an upheld report keeps it hidden', async () => {
    ok(await report(amal, fara, 'harassment'), 201);
    ok(await report(bina, fara, 'harassment'), 201);
    rejected(await report(amal, fara, 'harassment'), 409, 'REPORT_EXISTS');
    assert.equal((await discoverIds(esha)).includes(fara.profileId), true, 'two reports are not enough');
    ok(await report(chathu, fara, 'other'), 201);
    assert.equal((await discoverIds(esha)).includes(fara.profileId), false, 'three different verified members hide it');

    const queue = ok(await reviewer.get('/api/admin/staff/reports')).reports.filter(
      (r: { target: { profileId: string } }) => r.target.profileId === fara.profileId,
    );
    ok(await reviewer.post(`/api/admin/staff/reports/${queue[0].id}/decision`, { decision: 'upheld' }));
    for (const item of queue.slice(1)) ok(await reviewer.post(`/api/admin/staff/reports/${item.id}/decision`, { decision: 'dismissed' }));
    assert.equal((await discoverIds(esha)).includes(fara.profileId), false, 'upheld stays hidden');

    const draft = ok(await dilan.get('/api/v1/profiles')).profiles[0];
    rejected(
      await dilan.post('/api/v1/reports', { reporterProfileId: draft.id, profileId: amal.profileId, category: 'other' }),
      403,
      'VERIFICATION_REQUIRED',
    );
  });

  test('a photo report hides only that photo', async () => {
    const photoId = ok(await bina.client.post(`/api/v1/profiles/${bina.profileId}/photos`, (() => {
      const form = new FormData();
      form.set('file', new File([new Uint8Array(image)], 'photo.jpg', { type: 'image/jpeg' }));
      return form;
    })()), 201).photos[0].id;
    ok(await report(esha, bina, 'explicit_content', photoId), 201);
    const seen = ok(await esha.client.get(`/api/v1/discover/${bina.profileId}`));
    assert.equal(seen.photos.length, 0);
    assert.equal(seen.id, bina.profileId, 'the profile itself stays visible');
    const own = ok(await bina.client.get(`/api/v1/profiles/${bina.profileId}/photos`)).photos;
    assert.equal(own[0].hidden, true, 'the owner sees it marked hidden');

    // Staff see the reported content, hidden photo included, and every look is audited.
    const item = ok(await reviewer.get('/api/admin/staff/reports')).reports.find((r: { target: { photoId: string | null } }) => r.target.photoId === photoId);
    const content = ok(await reviewer.get(`/api/admin/staff/reports/${item.id}/content`));
    assert.equal(content.reportedPhotoId, photoId);
    const reported = content.profile.photos.find((p: { id: string }) => p.id === photoId);
    assert.equal(reported.hidden, true);
    assert.match(reported.url, /\/private\/photos\//);
    const [looked] = await t.db.select().from(auditEvent).where(and(eq(auditEvent.entityId, item.id), eq(auditEvent.action, 'report.content_viewed')));
    assert.ok(looked);
    rejected(await amal.client.get(`/api/admin/staff/reports/${item.id}/content`), 403, 'ADMIN_HEADER_REQUIRED');
  });
});

describe('engaged or married (section 7)', () => {
  test('needs the forfeit confirmation; hides the profile, ends the plan and closes open requests', async () => {
    const pending = ok(await send(amal, esha), 201);
    rejected(await esha.client.post(`/api/v1/profiles/${esha.profileId}/engaged`, {}), 400, 'VALIDATION');
    const done = ok(await esha.client.post(`/api/v1/profiles/${esha.profileId}/engaged`, { confirmForfeit: true }));
    assert.equal(done.status, 'engaged_or_married');
    assert.equal(ok(await esha.client.get(`/api/v1/profiles/${esha.profileId}/plan`)).active, false);
    const [closed] = await t.db.select().from(interest).where(eq(interest.id, pending.id));
    assert.equal(closed?.status, 'declined');
    assert.equal((await discoverIds(amal)).includes(esha.profileId), false);
    const [forfeit] = await t.db
      .select()
      .from(entitlementEvent)
      .where(and(eq(entitlementEvent.profileId, esha.profileId), eq(entitlementEvent.kind, 'forfeit')));
    assert.equal(forfeit?.reason, 'engaged_or_married');
  });
});
