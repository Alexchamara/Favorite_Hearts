/**
 * Every admin route against every kind of caller (docs/ADMIN-PANEL-PLAN.md, phase admin-7): a visitor, a member's
 * browser, a member session sent with the admin header, an invitation's setup session, revoked staff, the backup
 * reviewer and the owner. The routes come from the policy itself (admin/policy.ts) and from the app's own route
 * table, so a new route cannot go live without a permission, and every permission is tested.
 */
import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { sql } from 'drizzle-orm';
import { hasPermission, type StaffRole } from '@fh/shared';
import { createStaffInvite } from '../src/admin/invites.ts';
import { ADMIN_ROUTES, routePolicy, type RoutePolicy } from '../src/admin/policy.ts';
import { ADMIN_ORIGIN, Client, createTestApp, staffBrowser, STAFF_TEST_PASSWORD, type AdminClient } from './harness.ts';

type TestApp = Awaited<ReturnType<typeof createTestApp>>;
const SAMPLE_ID = '00000000-0000-4000-8000-000000000000';

/** A concrete path for a policy pattern: each :id becomes a sample id that matches nothing. */
const pathOf = (route: RoutePolicy) => route.path.source.replace(/^\^/, '').replace(/\$$/, '').replaceAll('[^/]+', SAMPLE_ID).replaceAll('\\/', '/');
const label = (route: RoutePolicy) => `${route.method} ${pathOf(route)}`;
const bodyFor = (route: RoutePolicy) => (route.method === 'GET' || route.method === 'DELETE' ? undefined : {});

let t: TestApp;
let owner: AdminClient;
let reviewer: AdminClient;
let enrolment: AdminClient;
let revoked: AdminClient;
let member: Client;

before(async () => {
  t = await createTestApp();
  owner = await staffBrowser(t, 'owner@favoritehearts.test', 'owner');
  reviewer = await staffBrowser(t, 'reviewer@favoritehearts.test', 'backup_reviewer');
  revoked = await staffBrowser(t, 'gone@favoritehearts.test', 'backup_reviewer');
  await t.db.execute(sql`update staff_member set revoked_at = now() where user_id = (select id from auth_user where email = 'gone@favoritehearts.test')`);
  const { link } = await createStaffInvite(t.deps, { email: 'halfway@favoritehearts.test', name: 'Halfway', role: 'backup_reviewer', invitedBy: null });
  enrolment = t.adminClient();
  assert.equal((await enrolment.post('/auth/staff-invite/accept', { token: link.split('#')[1], password: STAFF_TEST_PASSWORD })).status, 200);
  member = await t.client().signIn('member@example.test', 'A Member');
});

describe('the route table and the policy agree', () => {
  test('every admin route the app serves has a policy, and every policy has a route', () => {
    const served = t.app.routes
      .filter((r) => r.path.startsWith('/api/admin/') && !r.path.startsWith('/api/admin/auth') && r.method !== 'ALL' && !r.path.endsWith('*'))
      .map((r) => ({ method: r.method, path: r.path.replace(/^\/api\/admin/, '').replace(/\/$/, '') || '/' }));
    assert.ok(served.length >= ADMIN_ROUTES.length - 1, `the app serves ${served.length} admin routes`);
    const missing = served.filter((r) => !routePolicy(r.method, r.path.replace(/:[A-Za-z]+/g, SAMPLE_ID)));
    assert.deepEqual(missing, [], 'routes without a policy');
    const unused = ADMIN_ROUTES.filter((policy) => !served.some((r) => r.method === policy.method && policy.path.test(r.path.replace(/:[A-Za-z]+/g, SAMPLE_ID))));
    assert.deepEqual(unused.map(label), [], 'policies without a route');
    // Payments and plans are never the backup reviewer's (OWNER-DECISIONS section 9).
    for (const route of ADMIN_ROUTES.filter((r) => /^\/owner\//.test(pathOf(r)))) {
      assert.equal(hasPermission('backup_reviewer', route.permission), false, label(route));
    }
  });
});

describe('every admin route, every caller', () => {
  test('the policy lists every admin screen’s routes', () => assert.ok(ADMIN_ROUTES.length >= 61, `${ADMIN_ROUTES.length} routes`));

  test('a visitor and a member never get past the door', async () => {
    const visitor = t.adminClient();
    for (const route of ADMIN_ROUTES) {
      const res = await visitor.request(route.method, pathOf(route), bodyFor(route));
      assert.equal(res.status, 401, `${label(route)} as a visitor: ${JSON.stringify(res.body)}`);
      const fromMemberApp = await member.request(route.method, `/api/admin${pathOf(route)}`, bodyFor(route));
      assert.equal(fromMemberApp.status, 403, `${label(route)} from the member app`);
      assert.equal(fromMemberApp.body.code, 'ADMIN_HEADER_REQUIRED');
      // A member's session sent as if from the admin site is still not an admin session.
      member.headers = { 'x-fh-admin': '1', origin: ADMIN_ORIGIN };
      const forged = await member.request(route.method, `/api/admin${pathOf(route)}`, bodyFor(route));
      member.headers = {};
      assert.equal(forged.status, 401, `${label(route)} with a member session: ${JSON.stringify(forged.body)}`);
    }
  });

  test('an invitation’s setup session and revoked staff get nothing', async () => {
    for (const route of ADMIN_ROUTES) {
      const setup = await enrolment.request(route.method, pathOf(route), bodyFor(route));
      if (route.method === 'GET' && pathOf(route) === '/me') assert.equal(setup.status, 200);
      else assert.equal(setup.body?.code, 'ENROLMENT_INCOMPLETE', `${label(route)} during setup: ${JSON.stringify(setup.body)}`);
      const gone = await revoked.request(route.method, pathOf(route), bodyFor(route));
      assert.equal(gone.status, 401, `${label(route)} after revoking: ${JSON.stringify(gone.body)}`);
    }
  });

  test('each role reaches exactly the routes its permissions name', async () => {
    const refusals = new Set(['FORBIDDEN', 'NO_POLICY', 'ENROLMENT_INCOMPLETE', 'UNAUTHENTICATED', 'STEP_UP_REQUIRED']);
    for (const [role, browser] of [['backup_reviewer', reviewer], ['owner', owner]] as [StaffRole, AdminClient][]) {
      for (const route of ADMIN_ROUTES) {
        const res = await browser.request(route.method, pathOf(route), bodyFor(route));
        if (hasPermission(role, route.permission)) {
          assert.ok(!refusals.has(res.body?.code) && res.status !== 401, `${label(route)} should be open to ${role}: ${res.status} ${JSON.stringify(res.body)}`);
        } else {
          assert.equal(res.body?.code, 'FORBIDDEN', `${label(route)} should be closed to ${role}: ${res.status} ${JSON.stringify(res.body)}`);
        }
      }
      // Anything not in the policy is refused, whoever asks.
      for (const [method, path] of [['GET', '/owner/secret'], ['POST', '/members'], ['DELETE', '/audit'], ['GET', '/staff']] as const) {
        assert.equal((await browser.request(method, path, method === 'GET' || method === 'DELETE' ? undefined : {})).body?.code, 'NO_POLICY', `${method} ${path}`);
      }
    }
  });

  test('every risky route needs a fresh passkey or code, for the owner too', async () => {
    await t.db.execute(sql`update auth_session set step_up_at = now() - interval '6 minutes' where realm = 'admin'`);
    for (const route of ADMIN_ROUTES.filter((r) => r.stepUp)) {
      const res = await owner.request(route.method, pathOf(route), bodyFor(route));
      assert.equal(res.body?.code, 'STEP_UP_REQUIRED', `${label(route)}: ${JSON.stringify(res.body)}`);
    }
    // Every change to money, staff, rules, switches and members' standing is among them.
    const risky = ADMIN_ROUTES.filter((r) => r.stepUp).map(label);
    for (const must of ['POST /owner/payments/:id/approve', 'POST /owner/payments/:id/refund', 'PUT /owner/payment-settings/:id', 'POST /team/invites', 'POST /members/:id/ban', 'PUT /settings/:id', 'GET /audit/export']) {
      const [method, path] = must.split(' ');
      assert.ok(risky.includes(`${method} ${path!.replaceAll(':id', SAMPLE_ID)}`), `${must} needs step-up`);
    }
  });
});
