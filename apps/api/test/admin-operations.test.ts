/**
 * Overview, the email outbox and the system screen on the admin site (docs/ADMIN-PANEL-PLAN.md, phase admin-5), and
 * the record of background job runs.
 */
import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { user } from '../src/db/schema/auth.ts';
import { auditEvent, jobRun, notificationOutbox, storageDeletion } from '../src/db/schema/operations.ts';
import { pruneJobRuns, recordRun } from '../src/jobs/runs.ts';
import { createTestApp, staffBrowser, type AdminClient, type Res } from './harness.ts';

type TestApp = Awaited<ReturnType<typeof createTestApp>>;
let t: TestApp;
let owner: AdminClient;
let reviewer: AdminClient;

const ok = (res: Res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body;
};
const rejected = (res: Res, status: number, code: string) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body?.code, code, JSON.stringify(res.body));
};

before(async () => {
  t = await createTestApp();
  owner = await staffBrowser(t, 'owner@favoritehearts.test', 'owner');
  reviewer = await staffBrowser(t, 'reviewer@favoritehearts.test', 'backup_reviewer');
});

describe('background job runs', () => {
  test('each run is kept with its counts, or its error (and the error still reaches pg-boss)', async () => {
    const result = await recordRun(t.db, 'storage.cleanup', async () => ({ deleted: 3, failed: 0, nested: { kept: 2, text: 'x' }, list: [1, 2] }));
    assert.deepEqual(result.deleted, 3);
    await assert.rejects(recordRun(t.db, 'documents.purge', async () => Promise.reject(new Error('R2 unreachable'))), /R2 unreachable/);
    const runs = await t.db.select().from(jobRun);
    const good = runs.find((r) => r.name === 'storage.cleanup')!;
    assert.deepEqual([good.ok, good.summary], [true, { deleted: 3, failed: 0, 'nested.kept': 2, list: 2 }]);
    const bad = runs.find((r) => r.name === 'documents.purge')!;
    assert.deepEqual([bad.ok, bad.error], [false, 'R2 unreachable']);
    assert.ok(bad.finishedAt);
    await t.db.insert(jobRun).values({ name: 'storage.cleanup', startedAt: new Date(Date.now() - 31 * 86_400_000), ok: true });
    assert.equal(await pruneJobRuns(t.db), 1, 'runs older than 30 days go');
  });
});

describe('the overview', () => {
  test('both roles see what waits and since when; only the owner sees payments, alerts and problems', async () => {
    const member = await t.client().signIn('waiting@example.test', 'Waiting');
    ok(await member.sendDocument(), 201);
    const forReviewer = ok(await reviewer.get('/overview'));
    assert.equal(forReviewer.promiseHours, 48);
    assert.equal(forReviewer.queues.documents.count, 1);
    assert.ok(forReviewer.queues.documents.oldestAt);
    assert.equal(forReviewer.queues.payments, undefined);
    assert.equal(forReviewer.alerts, undefined);
    assert.equal(forReviewer.problems, undefined);
    assert.equal(forReviewer.switches.length, 3);

    const forOwner = ok(await owner.get('/overview'));
    assert.equal(forOwner.queues.payments.count, 0);
    assert.ok(forOwner.alerts.some((a: { kind: string }) => a.kind === 'staff_invited'), 'staff invitations alerted the owner');
    assert.deepEqual(Object.keys(forOwner.problems).sort(), ['emailsFailed', 'fileDeletionsFailing', 'jobsFailedToday', 'migrationsBehind']);
    assert.equal(forOwner.problems.migrationsBehind, false);
  });
});

describe('the email outbox (owner)', () => {
  test('failed emails are listed with masked addresses, and can be sent again or stopped', async () => {
    const member = await t.client().signIn('outbox@example.test', 'Outbox Person');
    const me = ok(await member.get('/api/v1/me'));
    const [failed] = await t.db
      .insert(notificationOutbox)
      .values({ eventKey: 'test:failed', recipientUserId: me.id, channel: 'email', template: 'plan_ended', status: 'failed', attempts: 5, lastError: 'Resend 500' })
      .returning();
    const [sent] = await t.db
      .insert(notificationOutbox)
      .values({ eventKey: 'test:sent', recipientUserId: me.id, channel: 'email', template: 'plan_ended', status: 'sent', attempts: 1 })
      .returning();

    rejected(await reviewer.get('/messages'), 403, 'FORBIDDEN');
    const list = ok(await owner.get('/messages?status=failed'));
    const row = list.messages.find((m: { id: string }) => m.id === failed!.id);
    assert.deepEqual([row.to.kind, row.to.address, row.lastError, row.attempts], ['member', 'o•••@example.test', 'Resend 500', 5]);

    ok(await owner.post(`/messages/${failed!.id}/retry`, {}));
    const [again] = await t.db.select().from(notificationOutbox).where(eq(notificationOutbox.id, failed!.id));
    assert.deepEqual([again?.status, again?.attempts, again?.lastError], ['queued', 0, null]);
    ok(await owner.post(`/messages/${failed!.id}/cancel`, {}));
    assert.equal((await t.db.select().from(notificationOutbox).where(eq(notificationOutbox.id, failed!.id)))[0]?.status, 'cancelled');
    rejected(await owner.post(`/messages/${sent!.id}/retry`, {}), 409, 'MESSAGE_NOT_CHANGEABLE');
    rejected(await owner.post(`/messages/${sent!.id}/cancel`, {}), 409, 'MESSAGE_NOT_CHANGEABLE');
    const actions = (await t.db.select({ action: auditEvent.action }).from(auditEvent).where(eq(auditEvent.entityId, failed!.id))).map((a) => a.action);
    assert.deepEqual(actions, ['message.retried', 'message.cancelled']);
    // Security alerts show the owner's mailbox itself.
    const queued = ok(await owner.get('/messages?status=queued'));
    assert.ok(queued.messages.some((m: { to: { kind: string; address: string } }) => m.to.kind === 'security_mailbox' && m.to.address === 'security@favoritehearts.test'));
    assert.equal((await t.db.select().from(user).where(eq(user.email, 'outbox@example.test'))).length, 1);
  });
});

describe('the system screen (owner)', () => {
  test('migrations, every job with its last run and failures, and failing file deletions', async () => {
    rejected(await reviewer.get('/system'), 403, 'FORBIDDEN');
    await t.db.insert(storageDeletion).values({ bucket: 'private', objectKey: 'photos/x', attempts: 2, lastError: 'timeout' });
    const view = ok(await owner.get('/system'));
    assert.equal(view.migrations.applied, view.migrations.expected);
    assert.deepEqual(
      view.jobs.map((j: { name: string }) => j.name).sort(),
      ['audit.chain_check', 'consent.connections_end', 'documents.purge', 'notifications.send', 'plans.expiry_warnings', 'retention.sweep', 'storage.cleanup'],
    );
    const purge = view.jobs.find((j: { name: string }) => j.name === 'documents.purge');
    assert.deepEqual([purge.last.ok, purge.lastFailure.error, purge.failures24h], [false, 'R2 unreachable', 1]);
    assert.deepEqual(view.fileDeletions.failing.map((f: { attempts: number; lastError: string }) => [f.attempts, f.lastError]), [[2, 'timeout']]);
    assert.ok(!JSON.stringify(view).includes('photos/x'), 'no file keys on screen');
    const overview = ok(await owner.get('/overview'));
    assert.deepEqual([overview.problems.jobsFailedToday, overview.problems.fileDeletionsFailing], [1, 1]);
    await t.db.execute(sql`delete from storage_deletion`);
  });
});
