/**
 * Members and moderation on the admin site (docs/ADMIN-PANEL-PLAN.md, phase admin-4; decisions A5 and A6).
 */
import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { desc, eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { user } from '../src/db/schema/auth.ts';
import { entitlementEvent } from '../src/db/schema/billing.ts';
import { connection } from '../src/db/schema/connections.ts';
import { photo, profile } from '../src/db/schema/members.ts';
import { auditEvent, retainedIdentity } from '../src/db/schema/operations.ts';
import { Client, createTestApp, staffBrowser, TEST_PASSWORD, type AdminClient, type Res } from './harness.ts';

type TestApp = Awaited<ReturnType<typeof createTestApp>>;
type Member = { client: Client; profileId: string; userId: string; email: string };

let t: TestApp;
let owner: AdminClient;
let reviewer: AdminClient;
let image: Buffer;

const DAY = 86_400_000;
const ok = (res: Res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body;
};
const rejected = (res: Res, status: number, code: string) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body?.code, code, JSON.stringify(res.body));
};

let phoneSeq = 300;
const nextPhone = () => `+9477555${String(phoneSeq++).padStart(4, '0')}`;
const base = {
  countryCode: 'LK',
  city: 'Galle',
  occupation: 'Nurse',
  education: 'BSc',
  maritalStatus: 'never_married',
  bio: 'Kind, steady and close to family; hoping to build an honest and gentle home.',
};

async function publishedMember(email: string, name: string, gender = 'woman'): Promise<Member> {
  const client = await t.client().signIn(email, name);
  ok(await client.verifyPhone(nextPhone()));
  const submitted = ok(await client.sendDocument(), 201);
  ok(await reviewer.post(`/api/admin/staff/verification/${submitted.id}/decision`, { decision: 'approved' }));
  const created = ok(await client.post('/api/v1/profiles', { management: 'self', adultDeclared: true }), 201);
  ok(await client.patch(`/api/v1/profiles/${created.id}`, { version: created.version, ...base, displayName: name, gender, birthDate: '1995-05-05', heightCm: 162 }));
  ok(await client.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'phone', value: nextPhone() }), 201);
  ok(await client.post(`/api/v1/profiles/${created.id}/publish`));
  const me = ok(await client.get('/api/v1/me'));
  return { client, profileId: created.id, userId: me.id, email };
}

const photoForm = () => {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(image)], 'photo.jpg', { type: 'image/jpeg' }));
  return form;
};
const profileStatus = async (id: string) => (await t.db.select({ status: profile.status }).from(profile).where(eq(profile.id, id)))[0]?.status;
const latestPlanEnd = async (profileId: string) =>
  (await t.db.select().from(entitlementEvent).where(eq(entitlementEvent.profileId, profileId)).orderBy(desc(entitlementEvent.seq)).limit(1))[0];
const audited = async (action: string) => t.db.select().from(auditEvent).where(eq(auditEvent.action, action));

before(async () => {
  t = await createTestApp();
  image = await sharp({ create: { width: 900, height: 700, channels: 3, background: '#b8a9c9' } }).jpeg().toBuffer();
  owner = await staffBrowser(t, 'owner@favoritehearts.test', 'owner');
  reviewer = await staffBrowser(t, 'reviewer@favoritehearts.test', 'backup_reviewer');
});

describe('finding a member', () => {
  test('search by name, email, phone or profile; contacts masked until revealed; every look logged', async () => {
    const nimali = await publishedMember('nimali@example.test', 'Nimali Perera');
    rejected(await reviewer.get('/members?q=ni'), 400, 'VALIDATION');
    const byName = ok(await reviewer.get('/members?q=nimali'));
    assert.equal(byName.members.length, 1);
    assert.equal(byName.members[0].email, 'n•••@example.test');
    assert.equal(ok(await reviewer.get('/members?q=NIMALI@example.test')).members[0].userId, nimali.userId);
    assert.equal(ok(await reviewer.get(`/members?q=${nimali.profileId}`)).members[0].userId, nimali.userId);
    // Staff accounts never appear as members.
    assert.equal(ok(await owner.get('/members?q=reviewer@favoritehearts.test')).members.length, 0);

    const page = ok(await reviewer.get(`/members/${nimali.userId}`));
    assert.deepEqual([page.account.status, page.account.email, page.profiles[0].status], ['active', 'n•••@example.test', 'published']);
    assert.equal(page.payments, null, 'the backup reviewer sees no payments');
    assert.equal(page.profiles[0].plan, null);
    assert.ok(Array.isArray(ok(await owner.get(`/members/${nimali.userId}`)).payments), 'the owner does');
    assert.equal(ok(await reviewer.post(`/members/${nimali.userId}/reveal`, { field: 'email' })).value, 'nimali@example.test');
    assert.ok((await audited('member.searched')).length >= 3);
    assert.ok((await audited('member.viewed')).length >= 2);
    assert.equal((await audited('member.contact_revealed')).length, 1);
    rejected(await reviewer.get('/members/no-such-account'), 404, 'NOT_FOUND');
  });
});

describe('suspension (decision A5): the member stops, connections stay, plan time is paused', () => {
  test('suspending hides the profile and stops the member; lifting restores it and moves the plan end forward', async () => {
    const kumari = await publishedMember('kumari@example.test', 'Kumari');
    const ravi = await publishedMember('ravi@example.test', 'Ravi', 'man');
    ok(await owner.post(`/api/admin/owner/profiles/${kumari.profileId}/plan/grant`, { planId: 'starter_1m', days: 30, reason: 'Test plan' }), 201);
    ok(await owner.post(`/api/admin/owner/profiles/${ravi.profileId}/plan/grant`, { planId: 'starter_1m', days: 30, reason: 'Test plan' }), 201);
    const sent = ok(await kumari.client.post(`/api/v1/profiles/${kumari.profileId}/interests`, { receiverProfileId: ravi.profileId, confirmSharing: true }), 201);
    ok(await ravi.client.post(`/api/v1/interests/${sent.id}/accept`));
    // The plan started ten days ago, before the suspension below.
    await t.db.execute(sql`alter table entitlement_event disable trigger entitlement_event_append_only`);
    await t.db.execute(sql`update entitlement_event set starts_at = starts_at - interval '10 days', ends_at = ends_at - interval '10 days' where profile_id = ${kumari.profileId}`);
    await t.db.execute(sql`alter table entitlement_event enable trigger entitlement_event_append_only`);
    const endsBefore = (await latestPlanEnd(kumari.profileId))!.endsAt!;

    rejected(await reviewer.post(`/members/${kumari.userId}/suspend`, { reason: 'x' }), 400, 'VALIDATION');
    assert.equal(ok(await reviewer.post(`/members/${kumari.userId}/suspend`, { reason: 'Asked members for money' })).profiles, 1);
    assert.equal(await profileStatus(kumari.profileId), 'suspended');
    rejected(await kumari.client.get(`/api/v1/profiles/${kumari.profileId}`), 403, 'ACCOUNT_SUSPENDED');
    rejected(await ravi.client.get(`/api/v1/discover/${kumari.profileId}`), 404, 'NOT_FOUND');
    const [kept] = await t.db.select().from(connection).where(eq(connection.profileLow, [kumari.profileId, ravi.profileId].sort()[0]!));
    assert.ok(kept && !kept.endedAt, 'the connection is kept on record');
    rejected(await reviewer.post(`/members/${kumari.userId}/suspend`, { reason: 'Again' }), 409, 'ACCOUNT_NOT_ACTIVE');
    // A profile that went with its account comes back with the account only.
    rejected(await reviewer.post(`/moderation/profiles/${kumari.profileId}/unsuspend`, { reason: 'Try' }), 409, 'ACCOUNT_SUSPENDED');

    // Three days pass while suspended.
    await t.db.execute(sql`update member_account set suspended_at = suspended_at - interval '3 days' where user_id = ${kumari.userId}`);
    await t.db.execute(sql`update profile set suspended_at = suspended_at - interval '3 days' where id = ${kumari.profileId}`);
    ok(await reviewer.post(`/members/${kumari.userId}/unsuspend`, { reason: 'Explained; first warning' }));
    assert.equal(await profileStatus(kumari.profileId), 'published');
    const after = (await latestPlanEnd(kumari.profileId))!;
    assert.equal(after.kind, 'replace');
    assert.equal(after.reason, 'suspension_lifted');
    assert.deepEqual([after.shortlistLimit, after.includedBoosts], [20, 0], 'and keeps the plan’s limits');
    const moved = (after.endsAt!.getTime() - endsBefore.getTime()) / DAY;
    assert.ok(moved > 2.99 && moved < 3.01, `the plan end moved by the suspended time (${moved} days)`);
    ok(await kumari.client.get(`/api/v1/profiles/${kumari.profileId}`));
    assert.ok(ok(await ravi.client.get(`/api/v1/discover/${kumari.profileId}`)));
    const [suspended] = await audited('member.suspended');
    assert.deepEqual([suspended?.reason, suspended?.actorRole], ['Asked members for money', 'backup_reviewer']);
  });

  test('a profile can be suspended on its own; suspending needs step-up', async () => {
    const asha = await publishedMember('asha@example.test', 'Asha');
    ok(await reviewer.post(`/moderation/profiles/${asha.profileId}/suspend`, { reason: 'Photos of someone else' }));
    assert.equal(await profileStatus(asha.profileId), 'suspended');
    ok(await reviewer.post(`/moderation/profiles/${asha.profileId}/unsuspend`, { reason: 'Real photos now' }));
    assert.equal(await profileStatus(asha.profileId), 'published');
    await t.db.execute(sql`update auth_session set step_up_at = now() - interval '6 minutes' where realm = 'admin'`);
    rejected(await reviewer.post(`/moderation/profiles/${asha.profileId}/suspend`, { reason: 'Later' }), 403, 'STEP_UP_REQUIRED');
    rejected(await owner.post(`/members/${asha.userId}/suspend`, { reason: 'Later' }), 403, 'STEP_UP_REQUIRED');
    // Back to fresh sessions for the rest of the file.
    owner = await staffBrowser(t, 'owner2@favoritehearts.test', 'owner');
    reviewer = await staffBrowser(t, 'reviewer@favoritehearts.test', 'backup_reviewer');
  });
});

describe('photos and reported content (section 7)', () => {
  test('staff hide a photo themselves; restoring dismisses its reports and shows it again', async () => {
    const mala = await publishedMember('mala@example.test', 'Mala');
    const sunil = await publishedMember('sunil@example.test', 'Sunil', 'man');
    const uploaded = ok(await mala.client.post(`/api/v1/profiles/${mala.profileId}/photos`, photoForm()), 201);
    const photoId = uploaded.photos?.[0]?.id;
    assert.ok(photoId, JSON.stringify(uploaded));
    ok(await sunil.client.post('/api/v1/reports', { reporterProfileId: sunil.profileId, profileId: mala.profileId, photoId, category: 'explicit_content', detail: 'Test' }), 201);

    const queue = ok(await reviewer.get('/moderation/photos'));
    const item = queue.photos.find((p: { id: string }) => p.id === photoId);
    assert.deepEqual([item.hidden, item.openReports, item.categories], [true, 1, ['explicit_content']]);
    assert.match(item.url, /^https:\/\/storage\.test\/private\//, 'staff see the original, by a short-lived link');

    const restored = ok(await reviewer.post(`/moderation/photos/${photoId}/restore`, { note: 'A beach photo, nothing explicit' }));
    assert.deepEqual(restored, { dismissed: 1, hidden: false });
    assert.equal((await t.db.select().from(photo).where(eq(photo.id, photoId)))[0]?.moderationStatus, 'visible');

    assert.equal(ok(await reviewer.post(`/moderation/photos/${photoId}/hide`, { reason: 'Shows a child' })).hidden, true);
    assert.equal(ok(await reviewer.get('/moderation/photos?show=hidden')).photos.find((p: { id: string }) => p.id === photoId).staffHidden, true);
    assert.deepEqual(ok(await reviewer.post(`/moderation/photos/${photoId}/restore`, { note: 'Was the member as a child' })), { dismissed: 0, hidden: false });
    assert.ok((await audited('photo.hidden')).length === 1 && (await audited('photo.restored')).length === 2);
  });

  test('a profile auto-hidden by a serious report is restored by dismissing its open reports', async () => {
    const dilani = await publishedMember('dilani@example.test', 'Dilani');
    const kamal = await publishedMember('kamal@example.test', 'Kamal', 'man');
    ok(await kamal.client.post('/api/v1/reports', { reporterProfileId: kamal.profileId, profileId: dilani.profileId, category: 'scam', detail: 'Test' }), 201);
    rejected(await kamal.client.get(`/api/v1/discover/${dilani.profileId}`), 404, 'NOT_FOUND');
    assert.deepEqual(ok(await reviewer.post(`/moderation/profiles/${dilani.profileId}/restore`, { note: 'Not a scam: checked' })), { dismissed: 1, hidden: false });
    ok(await kamal.client.get(`/api/v1/discover/${dilani.profileId}`));
  });
});

describe('the owner’s own powers', () => {
  test('a ban deletes the account now and bars its email and phone for 6 months (decision A6)', async () => {
    const scammer = await publishedMember('scam@example.test', 'Fake Name');
    rejected(await reviewer.post(`/members/${scammer.userId}/ban`, { reason: 'Scam', confirm: 'BAN' }), 403, 'FORBIDDEN');
    rejected(await owner.post(`/members/${scammer.userId}/ban`, { reason: 'Scam' }), 400, 'VALIDATION');
    const banned = ok(await owner.post(`/members/${scammer.userId}/ban`, { reason: 'Asked three members for money', confirm: 'BAN' }));
    assert.deepEqual([banned.banned, banned.profilesDeleted, banned.months], [true, 1, 6]);
    assert.equal(await profileStatus(scammer.profileId), 'deleted');
    const [kept] = await t.db.select().from(retainedIdentity).where(eq(retainedIdentity.userId, scammer.userId));
    assert.equal(kept?.banned, true);
    assert.ok(kept!.purgeAfter.getTime() > Date.now() + 170 * DAY);
    assert.equal((await t.db.select().from(user).where(eq(user.email, 'scam@example.test'))).length, 0);
    // The same email cannot sign up again.
    const again = await t.client().post('/api/auth/member/sign-up', { name: 'New Name', email: 'scam@example.test', password: TEST_PASSWORD, residenceCountry: 'LK', consent: true });
    rejected(again, 403, 'ADDRESS_BANNED');
    const [row] = await audited('member.banned');
    assert.deepEqual([row?.reason, row?.actorRole], ['Asked three members for money', 'owner']);
    rejected(await owner.get(`/members/${scammer.userId}`), 404, 'NOT_FOUND');
  });

  test('signing a member out ends every member-app session', async () => {
    const nadee = await publishedMember('nadee@example.test', 'Nadee');
    assert.ok(ok(await reviewer.post(`/members/${nadee.userId}/sign-out`, { reason: 'Says her phone was stolen' })).ended >= 1);
    rejected(await nadee.client.get('/api/v1/me'), 401, 'UNAUTHENTICATED');
  });
});
