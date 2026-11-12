/**
 * Staff management and the audit trail on the admin site (docs/ADMIN-PANEL-PLAN.md, phase admin-3).
 */
import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { and, eq, sql } from 'drizzle-orm';
import { auditAnchor, auditEvent, notificationOutbox } from '../src/db/schema/operations.ts';
import { checkAuditChain } from '../src/lib/audit-chain.ts';
import { createTestApp, staffBrowser, STAFF_TEST_PASSWORD, totp, type AdminClient, type Res } from './harness.ts';

type TestApp = Awaited<ReturnType<typeof createTestApp>>;

const ok = (res: Res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body;
};
const rejected = (res: Res, status: number, code: string) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body?.code, code, JSON.stringify(res.body));
};
const alerts = async (t: TestApp) =>
  (await t.db.select().from(notificationOutbox).where(eq(notificationOutbox.template, 'security_alert'))).map((row) => (row.payload as { kind: string }).kind);
const sessionToken = (browser: AdminClient) => decodeURIComponent(browser.cookies.get('fha.session_token') ?? '').split('.')[0];
const staleStepUp = (t: TestApp, browser: AdminClient) =>
  t.db.execute(sql`update auth_session set step_up_at = now() - interval '6 minutes' where token = ${sessionToken(browser)}`);

/** Joins from an invitation link the owner made: password, authenticator, sign-in. */
async function join(t: TestApp, link: string, email: string) {
  const setup = t.adminClient();
  ok(await setup.post('/auth/staff-invite/accept', { token: link.split('#')[1], password: STAFF_TEST_PASSWORD }));
  const { totpURI } = ok(await setup.post('/auth/two-factor/enable', { password: STAFF_TEST_PASSWORD }));
  ok(await setup.post('/auth/two-factor/verify-totp', { code: totp(totpURI) }));
  const browser = t.adminClient();
  ok(await browser.post('/auth/sign-in/email', { email, password: STAFF_TEST_PASSWORD }));
  ok(await browser.post('/auth/two-factor/verify-totp', { code: totp(totpURI) }));
  return browser;
}

describe('staff management (section 10: the owner plus one trusted backup)', () => {
  let t: TestApp;
  let owner: Awaited<ReturnType<typeof staffBrowser>>;
  let ownerId: string;
  before(async () => {
    t = await createTestApp();
    owner = await staffBrowser(t, 'owner@favoritehearts.test', 'owner', { name: 'The Owner' });
    ownerId = ok(await owner.get('/me')).id;
  });

  test('the owner invites one backup reviewer; a second needs the first gone', async () => {
    const { link } = ok(await owner.post('/team/invites', { email: 'Backup@FavoriteHearts.test', name: 'Backup One' }), 201);
    rejected(await owner.post('/team/invites', { email: 'other@favoritehearts.test', name: 'Other' }), 409, 'BACKUP_EXISTS');
    // Inviting the same person again replaces their link.
    const again = ok(await owner.post('/team/invites', { email: 'backup@favoritehearts.test', name: 'Backup One' }), 201);
    assert.notEqual(again.link, link);
    const listed = ok(await owner.get('/team'));
    assert.deepEqual(listed.invites.map((i: { email: string; role: string }) => [i.email, i.role]), [['backup@favoritehearts.test', 'backup_reviewer']]);
    assert.equal(listed.staff.find((s: { you: boolean }) => s.you).role, 'owner');

    const reviewer = await join(t, again.link, 'backup@favoritehearts.test');
    rejected(await reviewer.get('/team'), 403, 'FORBIDDEN');
    rejected(await reviewer.post('/team/invites', { email: 'x@favoritehearts.test', name: 'X' }), 403, 'FORBIDDEN');
    const row = ok(await owner.get('/team')).staff.find((s: { email: string }) => s.email === 'backup@favoritehearts.test');
    assert.deepEqual([row.role, row.twoFactorEnabled, row.activeSessions >= 1, Boolean(row.lastSignInAt)], ['backup_reviewer', true, true, true]);
    rejected(await owner.post('/team/invites', { email: 'third@favoritehearts.test', name: 'Third' }), 409, 'BACKUP_EXISTS');
  });

  test('every change needs a fresh passkey or code', async () => {
    await staleStepUp(t, owner);
    rejected(await owner.post('/team/invites', { email: 'x@favoritehearts.test', name: 'X' }), 403, 'STEP_UP_REQUIRED');
    ok(await owner.get('/team'), 200);
    ok(await owner.post('/auth/two-factor/verify-totp', { code: totp(owner.totpURI!, Date.now() + 30_000) }));
  });

  test('the owner’s own account and owner accounts are not changed here', async () => {
    rejected(await owner.post(`/team/${ownerId}/revoke`, { reason: 'Testing' }), 403, 'NOT_YOURSELF');
    rejected(await owner.post(`/team/${ownerId}/reset`, { reason: 'Testing' }), 403, 'NOT_YOURSELF');
    rejected(await owner.post('/team/nobody/revoke', { reason: 'Testing' }), 404, 'NOT_FOUND');
  });

  test('ending a reviewer’s sessions signs them out everywhere, with a reason, and tells the owner', async () => {
    const { staff } = ok(await owner.get('/team'));
    const backup = staff.find((s: { email: string }) => s.email === 'backup@favoritehearts.test');
    const { sessions } = ok(await owner.get(`/team/${backup.userId}/sessions`));
    assert.ok(sessions.length >= 1);
    assert.equal(sessions[0].network, '198.51.100.0/24');
    rejected(await owner.post(`/team/${backup.userId}/sessions/end`, {}), 400, 'VALIDATION');
    assert.ok(ok(await owner.post(`/team/${backup.userId}/sessions/end`, { reason: 'Lost laptop' })).ended >= 1);
    assert.equal(ok(await owner.get(`/team/${backup.userId}/sessions`)).sessions.length, 0);
    assert.ok((await alerts(t)).includes('staff_sessions_ended'));
    const [logged] = await t.db.select().from(auditEvent).where(eq(auditEvent.action, 'staff.sessions_ended'));
    assert.deepEqual([logged?.actorUserId, logged?.reason], [ownerId, 'Lost laptop']);
  });

  test('resetting lost devices removes two-step login and gives a new link; revoking ends access at once', async () => {
    const { staff } = ok(await owner.get('/team'));
    const backup = staff.find((s: { email: string }) => s.email === 'backup@favoritehearts.test');
    const { link } = ok(await owner.post(`/team/${backup.userId}/reset`, { reason: 'Phone stolen' }));
    const after = ok(await owner.get('/team')).staff.find((s: { email: string }) => s.email === 'backup@favoritehearts.test');
    assert.deepEqual([after.twoFactorEnabled, after.passkeys], [false, 0]);
    rejected(await t.adminClient().post('/auth/sign-in/email', { email: 'backup@favoritehearts.test', password: STAFF_TEST_PASSWORD }), 401, 'INVALID_EMAIL_OR_PASSWORD');
    const back = await join(t, link, 'backup@favoritehearts.test');
    ok(await back.get('/staff/verification'));

    ok(await owner.post(`/team/${backup.userId}/revoke`, { reason: 'Left the business' }));
    rejected(await back.get('/staff/verification'), 401, 'UNAUTHENTICATED');
    rejected(await owner.post(`/team/${backup.userId}/revoke`, { reason: 'Again' }), 409, 'ALREADY_REVOKED');
    const [revoked] = await t.db.select().from(auditEvent).where(eq(auditEvent.action, 'staff.revoked'));
    assert.deepEqual([revoked?.actorUserId, revoked?.reason, revoked?.ip], [ownerId, 'Left the business', '198.51.100.0/24']);
    assert.ok((await alerts(t)).includes('staff_revoked'));
    assert.ok((await alerts(t)).includes('staff_two_factor_reset'));
    // With the first one gone, a new backup can be invited; an open invitation can be withdrawn.
    const { link: next } = ok(await owner.post('/team/invites', { email: 'next@favoritehearts.test', name: 'Next' }), 201);
    const { invites } = ok(await owner.get('/team'));
    assert.equal(ok(await owner.delete(`/team/invites/${invites[0].id}`).then((res) => ({ ...res, status: res.status === 204 ? 200 : res.status }))), null);
    rejected(await t.adminClient().post('/auth/staff-invite/preview', { token: next.split('#')[1] }), 410, 'INVITE_INVALID');
  });
});

describe('the audit trail on the admin site', () => {
  let t: TestApp;
  let owner: AdminClient;
  let reviewer: AdminClient;
  before(async () => {
    t = await createTestApp();
    owner = await staffBrowser(t, 'owner@favoritehearts.test', 'owner', { name: 'The Owner' });
    reviewer = await staffBrowser(t, 'reviewer@favoritehearts.test', 'backup_reviewer', { name: 'The Reviewer' });
    ok(await owner.put('/owner/operations/document_submissions_paused', { enabled: true, reason: '=HYPERLINK("http://evil.test")' }));
    ok(await owner.put('/owner/operations/document_submissions_paused', { enabled: false, reason: 'Queue is short again' }));
  });

  test('the owner reads everything, newest first, in pages, with filters; staff appear by name', async () => {
    const first = ok(await owner.get('/audit?limit=2'));
    assert.equal(first.events.length, 2);
    assert.ok(first.events[0].seq > first.events[1].seq);
    const second = ok(await owner.get(`/audit?limit=2&before=${first.next}`));
    assert.ok(second.events[0].seq < first.events[1].seq);
    const switches = ok(await owner.get('/audit?action=operations.'));
    assert.ok(switches.events.length >= 2);
    assert.ok(switches.events.every((e: { action: string }) => e.action.startsWith('operations.')));
    assert.deepEqual([switches.events[0].actor.kind, switches.events[0].actor.name], ['staff', 'The Owner']);
    assert.equal(switches.events[0].network, '198.51.100.0/24');
    rejected(await owner.get('/audit?action=DROP TABLE'), 400, 'VALIDATION');
  });

  test('the backup reviewer reads only their own actions, and cannot export or check the chain', async () => {
    const own = ok(await reviewer.get('/audit'));
    assert.ok(own.events.length >= 1);
    assert.ok(own.events.every((e: { actor: { name?: string } }) => e.actor.name === 'The Reviewer'));
    const triedOwner = ok(await reviewer.get(`/audit?actor=${ok(await owner.get('/me')).id}`));
    assert.ok(triedOwner.events.every((e: { actor: { name?: string } }) => e.actor.name === 'The Reviewer'));
    rejected(await reviewer.get('/audit/export'), 403, 'FORBIDDEN');
    rejected(await reviewer.post('/audit/chain/check', {}), 403, 'FORBIDDEN');
  });

  test('an export needs step-up, is audited, and cannot carry a spreadsheet formula', async () => {
    const res = await t.app.request('http://localhost:8787/api/admin/audit/export?action=operations.', {
      headers: { origin: 'http://localhost:5190', 'x-fh-admin': '1', cookie: [...owner.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/csv/);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'a byte-order mark, so spreadsheets read it as UTF-8');
    const csv = bytes.subarray(3).toString('utf8');
    assert.match(csv, /^seq,time_utc,actor/);
    assert.ok(csv.includes(`"'=HYPERLINK(""http://evil.test"")"`), 'a leading = is made inert');
    const [exported] = await t.db.select().from(auditEvent).where(eq(auditEvent.action, 'audit.exported'));
    assert.ok(exported);
    await staleStepUp(t, owner);
    rejected(await owner.get('/audit/export'), 403, 'STEP_UP_REQUIRED');
  });

  test('the chain check passes, and catches the newest rows being removed', async () => {
    const { latest } = ok(await owner.post('/audit/chain/check', {}));
    assert.equal(latest.ok, true, JSON.stringify(latest));
    assert.equal(ok(await owner.get('/audit/chain')).latest.ok, true);
    // Someone with database access removes the newest rows, which the chain alone cannot show.
    await t.db.execute(sql`alter table audit_event disable trigger audit_event_delete_guard`);
    await t.db.execute(sql`delete from audit_event where seq >= (select max(seq) - 1 from audit_event)`);
    await t.db.execute(sql`alter table audit_event enable trigger audit_event_delete_guard`);
    const result = await checkAuditChain(t.deps);
    assert.equal(result.ok, false);
    assert.equal(result.previousHeadFound, false);
    assert.equal((await t.db.select().from(auditAnchor)).length, 2, 'each check is kept');
    assert.ok((await alerts(t)).includes('audit_chain_broken'));
    const [flagged] = await t.db.select().from(auditEvent).where(and(eq(auditEvent.action, 'audit.chain_broken')));
    assert.ok(flagged);
  });
});

describe('removing access also closes old links (security review, phase admin-7)', () => {
  test('a reset link handed out before the removal no longer works, and could not bring the account back', async () => {
    const t = await createTestApp();
    const owner = await staffBrowser(t, 'owner@favoritehearts.test', 'owner');
    const { link } = ok(await owner.post('/team/invites', { email: 'backup@favoritehearts.test', name: 'Backup' }), 201);
    await join(t, link, 'backup@favoritehearts.test');
    const backup = ok(await owner.get('/team')).staff.find((s: { email: string }) => s.email === 'backup@favoritehearts.test');
    const { link: resetLink } = ok(await owner.post(`/team/${backup.userId}/reset`, { reason: 'Lost phone' }));
    ok(await owner.post(`/team/${backup.userId}/revoke`, { reason: 'Changed my mind' }));
    // The open link was withdrawn with the removal.
    rejected(await t.adminClient().post('/auth/staff-invite/preview', { token: resetLink.split('#')[1] }), 410, 'INVITE_INVALID');
    // Even if it had stayed open (say, removed with a database tool), it could not undo the removal.
    await t.db.execute(sql`update staff_invite set revoked_at = null where email = 'backup@favoritehearts.test' and consumed_at is null`);
    rejected(
      await t.adminClient().post('/auth/staff-invite/accept', { token: resetLink.split('#')[1], password: STAFF_TEST_PASSWORD }),
      410,
      'INVITE_INVALID',
    );
    const still = (await t.db.execute(sql`select revoked_at from staff_member s join auth_user u on u.id = s.user_id where u.email = 'backup@favoritehearts.test'`)) as unknown as {
      rows: { revoked_at: unknown }[];
    };
    assert.ok(still.rows[0]?.revoked_at, 'still removed');
    // A new invitation made after the removal is how someone comes back.
    const { link: again } = ok(await owner.post('/team/invites', { email: 'backup@favoritehearts.test', name: 'Backup' }), 201);
    const back = await join(t, again, 'backup@favoritehearts.test');
    ok(await back.get('/staff/verification'));
  });
});
