/**
 * Setting up a profile (owner, 20 Nov 2026) through the real HTTP API: the candidate's email from step 1, an age
 * instead of a birth date, the optional city, finishing the setup (step 5), the profile publishing by itself once the
 * publisher's checks are done, the candidate's invitation on finishing, and one profile per account when accepting an
 * invitation.
 */
import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { ageOn } from '@fh/shared';
import { user } from '../src/db/schema/auth.ts';
import { privateContact, profile } from '../src/db/schema/members.ts';
import { auditEvent, notificationOutbox } from '../src/db/schema/operations.ts';
import { Client, createTestApp, latestCode, latestInvitationToken, staffBrowser, type AdminClient, type Res } from './harness.ts';

type App = Awaited<ReturnType<typeof createTestApp>>;
let t: App;
let reviewer: AdminClient;

const ok = (res: Res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body;
};
const rejected = (res: Res, status: number, code: string) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.code, code, JSON.stringify(res.body));
};

let phoneSeq = 100;
const nextPhone = () => `+9477555${String(phoneSeq++).padStart(4, '0')}`;

/** Steps 2 and 3: everything the wizard asks for, with an age and no city. */
const essentials = { gender: 'woman', age: 29, maritalStatus: 'never_married', countryCode: 'LK', region: 'Kandy', occupation: 'teacher', education: 'bachelors', heightCm: 160 };
const story = {
  bio: 'Calm, curious and close to family; hoping to build a kind and honest home.',
  diet: 'vegetarian',
  drinking: 'never',
  smoking: 'never',
  childrenPlan: 'would_like',
  familyInvolvement: 'decide_together',
  communityOpenness: 'open_to_any',
};

async function signedIn(email: string, name: string, checks: { phone?: boolean; document?: 'none' | 'pending' | 'approved' } = {}) {
  const client = await t.client().signIn(email, name);
  if (checks.phone ?? true) ok(await client.verifyPhone(nextPhone()));
  const document = checks.document ?? 'approved';
  let caseId: string | null = null;
  if (document !== 'none') {
    caseId = ok(await client.sendDocument(), 201).id;
    if (document === 'approved') ok(await reviewer.post(`/api/admin/staff/verification/${caseId}/decision`, { decision: 'approved' }));
  }
  return { client, caseId };
}

/** A profile filled in through steps 1–4 (not finished). */
async function setUp(client: Client, create: Record<string, unknown> = { management: 'self', adultDeclared: true }, name = 'Nethmi') {
  const created = ok(await client.post('/api/v1/profiles', create), 201);
  const filled = ok(await client.patch(`/api/v1/profiles/${created.id}`, { version: created.version, displayName: name, ...essentials, ...story }));
  ok(await client.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'phone', value: nextPhone() }), 201);
  return filled.id as string;
}

const finish = (client: Client, id: string) => client.post(`/api/v1/profiles/${id}/finish-setup`, { confirm: true });

before(async () => {
  t = await createTestApp();
  reviewer = await staffBrowser(t, 'reviewer@favoritehearts.test', 'backup_reviewer');
});

describe('setting up a profile (owner, 20 Nov 2026)', () => {
  test('step 1: the candidate’s email is kept as a private, unshared contact; the manager’s own email is refused', async () => {
    const { client } = await signedIn('padma@example.test', 'Padma');
    rejected(
      await client.post('/api/v1/profiles', { management: 'manager', relationship: 'mother', authorityDeclared: true, candidateEmail: 'PADMA@example.test' }),
      400,
      'VALIDATION',
    );
    rejected(await client.post('/api/v1/profiles', { management: 'manager', relationship: 'mother', authorityDeclared: true, candidateEmail: 'not an email' }), 400, 'VALIDATION');
    const created = ok(
      await client.post('/api/v1/profiles', { management: 'manager', relationship: 'mother', authorityDeclared: true, candidateEmail: ' Dilini@Example.test ' }),
      201,
    );
    const email = created.contacts.find((contact: { kind: string }) => contact.kind === 'email');
    assert.deepEqual([email.person, email.value, email.shareWithConnections], ['candidate', 'dilini@example.test', false]);
  });

  test('step 2: an age is stored as the birth date that many years ago; out of range, or with a birth date, is refused', async () => {
    const { client } = await signedIn('ama@example.test', 'Ama', { phone: false, document: 'none' });
    const created = ok(await client.post('/api/v1/profiles', { management: 'self', adultDeclared: true }), 201);
    const saved = ok(await client.patch(`/api/v1/profiles/${created.id}`, { version: created.version, age: 31 }));
    assert.equal(ageOn(saved.fields.birthDate), 31);
    rejected(await client.patch(`/api/v1/profiles/${created.id}`, { version: saved.version, age: 17 }), 400, 'VALIDATION');
    rejected(await client.patch(`/api/v1/profiles/${created.id}`, { version: saved.version, age: 101 }), 400, 'VALIDATION');
    rejected(await client.patch(`/api/v1/profiles/${created.id}`, { version: saved.version, age: 30, birthDate: '1995-01-01' }), 400, 'VALIDATION');
  });

  test('step 2: picked list values are stored in the list’s own spelling', async () => {
    const { client } = await signedIn('kavi@example.test', 'Kavi', { phone: false, document: 'none' });
    const created = ok(await client.post('/api/v1/profiles', { management: 'self', adultDeclared: true }), 201);
    const saved = ok(
      await client.patch(`/api/v1/profiles/${created.id}`, {
        version: created.version,
        occupation: 'software ENGINEER',
        languages: ['sinhala', 'English'],
        hobbies: ['reading', 'Kite flying'],
        motherOccupation: 'homemaker',
      }),
    );
    assert.deepEqual(
      [saved.fields.occupation, saved.fields.languages, saved.fields.hobbies, saved.fields.motherOccupation],
      ['Software engineer', ['Sinhala', 'English'], ['Reading', 'Kite flying'], 'Homemaker'],
    );
  });

  test('step 5: Finish needs the confirmation, the lifestyle answers and the publisher’s checks under way', async () => {
    const { client } = await signedIn('ruvini@example.test', 'Ruvini', { document: 'none' });
    const created = ok(await client.post('/api/v1/profiles', { management: 'self', adultDeclared: true }), 201);
    ok(await client.patch(`/api/v1/profiles/${created.id}`, { version: created.version, displayName: 'Ruvini', ...essentials, bio: story.bio }));
    ok(await client.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'phone', value: nextPhone() }), 201);
    rejected(await client.post(`/api/v1/profiles/${created.id}/finish-setup`, {}), 400, 'VALIDATION');
    const incomplete = await finish(client, created.id);
    rejected(incomplete, 400, 'SETUP_INCOMPLETE');
    assert.ok(incomplete.body.fields.diet && incomplete.body.fields.communityOpenness);
    const current = ok(await client.get(`/api/v1/profiles/${created.id}`));
    ok(await client.patch(`/api/v1/profiles/${created.id}`, { version: current.version, ...story }));
    rejected(await finish(client, created.id), 403, 'VERIFICATION_REQUIRED');
  });

  test('a profile with everything done publishes on Finish, without a city', async () => {
    const { client } = await signedIn('sanduni@example.test', 'Sanduni');
    const id = await setUp(client, undefined, 'Sanduni');
    const result = ok(await finish(client, id));
    assert.deepEqual([result.published, result.profile.status, result.profile.publishPending, result.invitation], [true, 'published', false, 'skipped']);
    assert.equal(result.profile.fields.city, null);
    assert.ok(result.profile.setupCompletedAt);
    // Finishing again changes nothing.
    assert.equal(ok(await finish(client, id)).profile.status, 'published');
  });

  test('a finished profile waiting for its document publishes when staff approve it, with an email and an audit note', async () => {
    const { client, caseId } = await signedIn('ishara@example.test', 'Ishara', { document: 'pending' });
    const id = await setUp(client, undefined, 'Ishara');
    const result = ok(await finish(client, id));
    assert.deepEqual([result.published, result.profile.status, result.profile.publishPending], [false, 'draft', true]);

    ok(await reviewer.post(`/api/admin/staff/verification/${caseId}/decision`, { decision: 'approved' }));
    const view = ok(await client.get(`/api/v1/profiles/${id}`));
    assert.deepEqual([view.status, view.publishPending], ['published', false]);
    const [mail] = await t.db.select().from(notificationOutbox).where(eq(notificationOutbox.eventKey, `profile_published:${id}`));
    assert.equal(mail?.template, 'profile_published');
    const [note] = await t.db.select().from(auditEvent).where(eq(auditEvent.entityId, caseId!));
    assert.deepEqual((note?.metadata as { autoPublished?: string[] }).autoPublished, [id]);
  });

  test('a finished profile publishes once the phone is verified again; an objected one never does', async () => {
    const { client } = await signedIn('lakmini@example.test', 'Lakmini');
    const id = await setUp(client, undefined, 'Lakmini');
    const me = ok(await client.get('/api/v1/me'));
    // The phone check lapsed before Finish took effect (direct writes stand in for Better Auth).
    await t.db.update(user).set({ phoneNumberVerified: false }).where(eq(user.id, me.id));
    await t.db.update(profile).set({ setupCompletedAt: new Date() }).where(eq(profile.id, id));
    await t.db.update(user).set({ phoneNumberVerified: true }).where(eq(user.id, me.id));
    assert.equal(ok(await client.get(`/api/v1/profiles/${id}`)).status, 'published');

    const other = await signedIn('nirmala@example.test', 'Nirmala', { document: 'pending' });
    const objected = await setUp(other.client, undefined, 'Nirmala');
    ok(await finish(other.client, objected));
    await t.db.update(profile).set({ candidateObjectionAt: new Date() }).where(eq(profile.id, objected));
    ok(await reviewer.post(`/api/admin/staff/verification/${other.caseId}/decision`, { decision: 'approved' }));
    assert.equal(ok(await other.client.get(`/api/v1/profiles/${objected}`)).status, 'draft');
  });

  test('a manager’s Finish invites the candidate at the email from step 1, once', async () => {
    const { client } = await signedIn('sunethra@example.test', 'Sunethra');
    const id = await setUp(client, { management: 'manager', relationship: 'mother', authorityDeclared: true, candidateEmail: 'tharushi@example.test' }, 'Tharushi');
    const result = ok(await finish(client, id));
    assert.deepEqual([result.published, result.invitation], [true, 'sent']);
    assert.equal(t.outbox.emails.filter((mail) => mail.to === 'tharushi@example.test').length, 1);
    assert.equal(ok(await finish(client, id)).invitation, 'skipped');
    assert.equal(t.outbox.emails.filter((mail) => mail.to === 'tharushi@example.test').length, 1);
    const [email] = await t.db.select().from(privateContact).where(eq(privateContact.value, 'tharushi@example.test'));
    assert.equal(email?.shareWithConnections, false);
  });

  test('an account that already runs a profile cannot accept an invitation to another one', async () => {
    const mother = await signedIn('chamari@example.test', 'Chamari');
    const id = await setUp(mother.client, { management: 'manager', relationship: 'mother', authorityDeclared: true, candidateEmail: 'busy@example.test' }, 'Hiruni');
    ok(await finish(mother.client, id));
    const token = latestInvitationToken(t.outbox, 'busy@example.test');
    ok(await t.client().post('/api/v1/invitations/code', { token }));
    const code = latestCode(t.outbox, 'busy@example.test');
    // The invited person already manages a profile of their own family's.
    const busy = await signedIn('busy@example.test', 'Busy');
    await setUp(busy.client, { management: 'manager', relationship: 'father', authorityDeclared: true }, 'Kasun');
    rejected(await busy.client.post('/api/v1/invitations/accept', { token, code }), 409, 'HAS_PROFILE');
  });
});
