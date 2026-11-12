/**
 * The owner's editable rules (docs/ADMIN-PANEL-PLAN.md, phase admin-6): bounds, step-up and audit, and that each
 * changed rule changes what the API and the database do.
 */
import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { DEFAULT_RULES, TEXT_CONSTANTS } from '@fh/shared';
import { profile } from '../src/db/schema/members.ts';
import { auditEvent } from '../src/db/schema/operations.ts';
import { Client, createTestApp, staffBrowser, type AdminClient, type Res } from './harness.ts';

type TestApp = Awaited<ReturnType<typeof createTestApp>>;
type Member = { client: Client; profileId: string; userId: string };

let t: TestApp;
let owner: AdminClient;
let reviewer: AdminClient;
let image: Buffer;

const ok = (res: Res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body;
};
const rejected = (res: Res, status: number, code: string) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body?.code, code, JSON.stringify(res.body));
};

let phoneSeq = 500;
const nextPhone = () => `+9477444${String(phoneSeq++).padStart(4, '0')}`;
const base = {
  countryCode: 'LK',
  city: 'Matara',
  occupation: 'Engineer',
  education: 'BSc',
  maritalStatus: 'never_married',
  bio: 'Honest, warm and steady; looking for a kind partner and a calm, happy home.',
};
let seq = 0;
async function publishedMember(gender = 'woman'): Promise<Member> {
  seq += 1;
  const client = await t.client().signIn(`rules${seq}@example.test`, `Rules Member ${seq}`);
  ok(await client.verifyPhone(nextPhone()));
  const submitted = ok(await client.sendDocument(), 201);
  ok(await reviewer.post(`/api/admin/staff/verification/${submitted.id}/decision`, { decision: 'approved' }));
  const created = ok(await client.post('/api/v1/profiles', { management: 'self', adultDeclared: true }), 201);
  ok(await client.patch(`/api/v1/profiles/${created.id}`, { version: created.version, ...base, displayName: `Member ${seq}`, gender, birthDate: '1994-04-04', heightCm: 165 }));
  ok(await client.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'phone', value: nextPhone() }), 201);
  ok(await client.post(`/api/v1/profiles/${created.id}/publish`));
  const me = ok(await client.get('/api/v1/me'));
  return { client, profileId: created.id, userId: me.id };
}
const setRule = (key: string, value: number) => owner.put(`/settings/${key}`, { value, reason: 'Testing the rule' });
const photoForm = () => {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(image)], 'photo.jpg', { type: 'image/jpeg' }));
  return form;
};

before(async () => {
  t = await createTestApp();
  image = await sharp({ create: { width: 900, height: 700, channels: 3, background: '#a9c9b8' } }).jpeg().toBuffer();
  owner = await staffBrowser(t, 'owner@favoritehearts.test', 'owner');
  reviewer = await staffBrowser(t, 'reviewer@favoritehearts.test', 'backup_reviewer');
});

describe('the rules screen', () => {
  test('the rules start as decided, are public to read, and only the owner changes one, within bounds, with a reason', async () => {
    assert.deepEqual(ok(await t.client().get('/api/v1/rules')).rules, DEFAULT_RULES);
    rejected(await reviewer.get('/settings'), 403, 'FORBIDDEN');
    const { settings } = ok(await owner.get('/settings'));
    assert.equal(settings.length, 8);
    assert.ok(settings.every((s: { value: number; default: number }) => s.value === s.default));

    rejected(await owner.put('/settings/shortlist_limit', { value: 1000, reason: 'Too many' }), 400, 'VALIDATION');
    rejected(await owner.put('/settings/shortlist_limit', { value: 7.5, reason: 'Half' }), 400, 'VALIDATION');
    rejected(await owner.put('/settings/shortlist_limit', { value: 30 }), 400, 'VALIDATION');
    rejected(await owner.put('/settings/no_such_rule', { value: 3, reason: 'Nothing' }), 404, 'NOT_FOUND');
    rejected(await reviewer.put('/settings/shortlist_limit', { value: 30, reason: 'Not mine' }), 403, 'FORBIDDEN');
    await t.db.execute(sql`update auth_session set step_up_at = now() - interval '6 minutes' where realm = 'admin'`);
    rejected(await owner.put('/settings/shortlist_limit', { value: 30, reason: 'Later' }), 403, 'STEP_UP_REQUIRED');
    owner = await staffBrowser(t, 'owner2@favoritehearts.test', 'owner');
    reviewer = await staffBrowser(t, 'reviewer@favoritehearts.test', 'backup_reviewer');
  });
});

describe('each rule changes what happens', () => {
  test('shortlist size: a member without a plan saves up to the new limit', async () => {
    const saver = await publishedMember('man');
    const targets: Member[] = [];
    for (let i = 0; i < 6; i += 1) targets.push(await publishedMember());
    ok(await setRule('shortlist_limit', 5));
    assert.equal(ok(await t.client().get('/api/v1/rules')).rules.shortlist_limit, 5, 'the new value is read at once');
    for (const target of targets.slice(0, 5)) ok(await saver.client.post(`/api/v1/profiles/${saver.profileId}/shortlist`, { profileId: target.profileId }), 204);
    rejected(await saver.client.post(`/api/v1/profiles/${saver.profileId}/shortlist`, { profileId: targets[5]!.profileId }), 409, 'SHORTLIST_FULL');
    assert.equal(ok(await saver.client.get(`/api/v1/profiles/${saver.profileId}/shortlist`)).limit, 5);
    const [logged] = await t.db.select().from(auditEvent).where(eq(auditEvent.action, 'setting.changed'));
    assert.deepEqual([logged?.entityId, logged?.metadata, logged?.reason], ['shortlist_limit', { before: 20, after: 5 }, 'Testing the rule']);
    assert.equal(TEXT_CONSTANTS.shortlistLimit, 5, 'texts name the live limit');
  });

  test('photos per profile: the API refuses a photo above the new number', async () => {
    const member = await publishedMember();
    ok(await setRule('max_photos', 1));
    ok(await member.client.post(`/api/v1/profiles/${member.profileId}/photos`, photoForm()), 201);
    rejected(await member.client.post(`/api/v1/profiles/${member.profileId}/photos`, photoForm()), 409, 'PHOTO_LIMIT');
    rejected(await setRule('max_photos', 6), 400, 'VALIDATION');
    ok(await setRule('max_photos', 5));
  });

  test('reports: two different verified members hide a profile when the owner sets two', async () => {
    const target = await publishedMember();
    const first = await publishedMember('man');
    const second = await publishedMember('man');
    ok(await setRule('report_hide_other', 2));
    ok(await first.client.post('/api/v1/reports', { reporterProfileId: first.profileId, profileId: target.profileId, category: 'other', detail: 'Test' }), 201);
    assert.equal((await t.db.select().from(profile).where(eq(profile.id, target.profileId)))[0]?.moderationHiddenAt, null);
    ok(await second.client.post('/api/v1/reports', { reporterProfileId: second.profileId, profileId: target.profileId, category: 'other', detail: 'Test' }), 201);
    assert.ok((await t.db.select().from(profile).where(eq(profile.id, target.profileId)))[0]?.moderationHiddenAt, 'hidden at two');
  });

  test('request wait: the same pair can ask again after the new number of days', async () => {
    const asker = await publishedMember('man');
    const asked = await publishedMember();
    for (const m of [asker, asked]) {
      ok(await owner.post(`/api/admin/owner/profiles/${m.profileId}/plan/grant`, { planId: 'starter_1m', days: 30, reason: 'Test plan' }), 201);
    }
    const sent = ok(await asker.client.post(`/api/v1/profiles/${asker.profileId}/interests`, { receiverProfileId: asked.profileId, confirmSharing: true }), 201);
    ok(await asked.client.post(`/api/v1/interests/${sent.id}/decline`), 204);
    await t.db.execute(sql`update interest set responded_at = now() - interval '2 days' where id = ${sent.id}`);
    const again = { receiverProfileId: asked.profileId, confirmSharing: true };
    rejected(await asker.client.post(`/api/v1/profiles/${asker.profileId}/interests`, again), 409, 'REQUEST_COOLDOWN');
    ok(await setRule('request_cooldown_days', 1));
    ok(await asker.client.post(`/api/v1/profiles/${asker.profileId}/interests`, again), 201);
  });

  test('managers: new accounts get the new limit; existing ones keep theirs', async () => {
    const before = await t.client().signIn('before-change@example.test', 'Before');
    ok(await before.get('/api/v1/profiles'));
    ok(await setRule('default_manager_capacity', 4));
    const after = await t.client().signIn('after-change@example.test', 'After');
    ok(await after.get('/api/v1/profiles'));
    assert.equal(ok(await after.get('/api/v1/me')).memberAccount.maxManagedProfiles, 4);
    assert.equal(ok(await before.get('/api/v1/me')).memberAccount.maxManagedProfiles, 3);
  });

  test('renewals: the window and the grace are read by the database rules', async () => {
    ok(await setRule('renewal_window_days', 14));
    ok(await setRule('renewal_grace_days', 0));
    const checked = (await t.db.execute(sql`select app.setting_int('renewal_window_days', 7) as w, app.setting_int('renewal_grace_days', 3) as g`)) as unknown as {
      rows: { w: number; g: number }[];
    };
    assert.deepEqual([checked.rows[0]!.w, checked.rows[0]!.g], [14, 0]);
    const { settings } = ok(await owner.get('/settings'));
    assert.equal(settings.find((s: { key: string }) => s.key === 'renewal_grace_days').value, 0);
    assert.equal(ok(await owner.get('/settings')).changes.length >= 2, true);
  });
});
