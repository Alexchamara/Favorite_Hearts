/**
 * The admin site's Overview, Messages and System screens (docs/ADMIN-PANEL-PLAN.md, phase admin-5).
 *
 *   GET  /api/admin/overview               what waits and for how long (against the 48-hour promise), the service
 *                                          switches; for the owner also payments, recent security alerts, problems
 *   GET  /api/admin/messages?status=       the email outbox (owner): failed, queued, sending, sent or cancelled
 *   POST /api/admin/messages/:id/retry     send a failed or cancelled email again (owner)
 *   POST /api/admin/messages/:id/cancel    stop a queued or failed email (owner)
 *   GET  /api/admin/system                 migrations, background jobs, failed file deletions, the chain check (owner)
 *
 * Counts and times only, plus masked member addresses in the outbox: no message contents, documents or file keys.
 */
import { desc, eq, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { OPERATIONS_FLAGS } from '@fh/shared';
import { appliedMigrations, EXPECTED_MIGRATIONS } from '../../db/migrations.ts';
import { jobRun, notificationOutbox, operationsFlag } from '../../db/schema/operations.ts';
import { fail, isoDate, parse, withActor, type AppEnv } from '../../http.ts';
import { audit } from '../../lib/audit.ts';
import { latestChainCheck } from '../../lib/audit-chain.ts';
import { maskContact } from '../../lib/invitation-tokens.ts';
import { rows } from '../../lib/profile-view.ts';
import { JOBS } from '../../jobs/runs.ts';
import { PHONE_ONLY_EMAIL_DOMAIN } from '../../messaging/messenger.ts';
import { requireStaff } from '../../middleware/session.ts';

/** The review promise (OWNER-DECISIONS section 10): documents and payments within 48 hours. */
export const REVIEW_PROMISE_HOURS = 48;

const isOwner = (c: Context<AppEnv>) => c.var.staffRole === 'owner';

export const overview = new Hono<AppEnv>().use(requireStaff('owner', 'backup_reviewer'));

overview.get('/', async (c) => {
  const { db } = c.var.deps;
  const [q] = rows<Record<string, number | string | Date | null>>(
    await db.execute(sql`
      select
        (select count(*)::int from verification_case where status = 'pending') as documents,
        (select min(submitted_at) from verification_case where status = 'pending') as documents_oldest,
        (select count(*)::int from report where status = 'open') as reports,
        (select min(created_at) from report where status = 'open') as reports_oldest,
        (select count(*)::int from profile p where p.moderation_hidden_at is not null and p.status <> 'deleted') as hidden_profiles,
        (select min(p.moderation_hidden_at) from profile p where p.moderation_hidden_at is not null and p.status <> 'deleted') as hidden_profiles_oldest,
        (select count(*)::int from photo ph where ph.moderation_status = 'hidden' and ph.staff_hidden_at is null
           and exists (select 1 from report r where r.target_photo_id = ph.id and r.status = 'open')) as hidden_photos,
        (select min(r.created_at) from report r join photo ph on ph.id = r.target_photo_id
           where r.status = 'open' and ph.moderation_status = 'hidden' and ph.staff_hidden_at is null) as hidden_photos_oldest,
        (select count(*)::int from payment_submission where status in ('pending_review', 'held')) as payments,
        (select min(proof_submitted_at) from payment_submission where status in ('pending_review', 'held')) as payments_oldest,
        (select count(*)::int from member_account where residence_status = 'change_requested' and status = 'active') as residence,
        (select min(residence_requested_at) from member_account where residence_status = 'change_requested' and status = 'active') as residence_oldest,
        (select count(*)::int from member_account where status = 'suspended') as suspended_accounts`),
  );
  const queue = (count: string, oldest: string) => ({ count: Number(q![count]), oldestAt: isoDate(q![oldest] as string | Date | null) });
  const flags = await db.select({ key: operationsFlag.key, enabled: operationsFlag.enabled, reason: operationsFlag.reason, updatedAt: operationsFlag.updatedAt }).from(operationsFlag);
  const body: Record<string, unknown> = {
    promiseHours: REVIEW_PROMISE_HOURS,
    queues: {
      documents: queue('documents', 'documents_oldest'),
      reports: queue('reports', 'reports_oldest'),
      hiddenProfiles: queue('hidden_profiles', 'hidden_profiles_oldest'),
      hiddenPhotos: queue('hidden_photos', 'hidden_photos_oldest'),
      ...(isOwner(c) ? { payments: queue('payments', 'payments_oldest'), residence: queue('residence', 'residence_oldest') } : {}),
    },
    suspendedAccounts: Number(q!.suspended_accounts),
    // Every switch, set or not (a switch never touched has no row and is off).
    switches: OPERATIONS_FLAGS.map((key) => {
      const f = flags.find((flag) => flag.key === key);
      return { key, enabled: Boolean(f?.enabled), reason: f?.reason ?? null, updatedAt: f ? f.updatedAt.toISOString() : null };
    }),
  };
  if (isOwner(c)) {
    const alerts = await db
      .select({ payload: notificationOutbox.payload, status: notificationOutbox.status, createdAt: notificationOutbox.createdAt })
      .from(notificationOutbox)
      .where(eq(notificationOutbox.template, 'security_alert'))
      .orderBy(desc(notificationOutbox.createdAt))
      .limit(10);
    const [problems] = rows<{ outbox_failed: number; storage_failing: number; jobs_failed: number }>(
      await db.execute(sql`
        select (select count(*)::int from notification_outbox where status = 'failed') as outbox_failed,
               (select count(*)::int from storage_deletion where attempts > 0) as storage_failing,
               (select count(*)::int from job_run where ok = false and started_at > now() - interval '24 hours') as jobs_failed`),
    );
    const applied = await appliedMigrations(db);
    body.alerts = alerts.map((a) => {
      const payload = a.payload as { kind?: string; staff?: { name?: string } | null };
      return { kind: payload.kind ?? 'unknown', staffName: payload.staff?.name ?? null, status: a.status, at: a.createdAt.toISOString() };
    });
    body.problems = {
      emailsFailed: problems!.outbox_failed,
      fileDeletionsFailing: problems!.storage_failing,
      jobsFailedToday: problems!.jobs_failed,
      migrationsBehind: applied !== null && applied < EXPECTED_MIGRATIONS,
    };
    body.chain = await latestChainCheck(db);
  }
  return c.json(body);
});

export const messages = new Hono<AppEnv>().use(requireStaff('owner'));

const STATUSES = ['failed', 'queued', 'sending', 'sent', 'cancelled'] as const;

messages.get('/', async (c) => {
  const status = parse(z.enum(STATUSES).default('failed'), c.req.query('status'));
  const found = rows<{
    id: string;
    template: string;
    channel: string;
    status: string;
    attempts: number;
    last_error: string | null;
    created_at: string | Date;
    sent_at: string | Date | null;
    recipient_address: string | null;
    email: string | null;
    name: string | null;
  }>(
    await c.var.deps.db.execute(sql`
      select o.id, o.template, o.channel::text as channel, o.status::text as status, o.attempts, o.last_error, o.created_at, o.sent_at,
             o.recipient_address, u.email, u.name
      from notification_outbox o left join auth_user u on u.id = o.recipient_user_id
      where o.status = ${status}::notification_status
      order by o.created_at desc limit 100`),
  );
  return c.json({
    messages: found.map((m) => ({
      id: m.id,
      template: m.template,
      channel: m.channel,
      status: m.status,
      attempts: m.attempts,
      lastError: m.last_error,
      createdAt: isoDate(m.created_at),
      sentAt: isoDate(m.sent_at),
      // The security mailbox is the owner's own; members only by name and a masked address.
      to: m.recipient_address
        ? { kind: 'security_mailbox', address: m.recipient_address }
        : { kind: 'member', name: m.name || null, address: m.email && !m.email.endsWith(`@${PHONE_ONLY_EMAIL_DOMAIN}`) ? maskContact('email', m.email) : null },
    })),
  });
});

async function changeMessage(c: Context<AppEnv>, from: string[], set: Partial<typeof notificationOutbox.$inferInsert>, action: string) {
  const id = parse(z.uuid(), c.req.param('id'));
  const [changed] = rows<{ id: string; template: string }>(
    await c.var.deps.db.execute(sql`
      update notification_outbox set
        status = ${set.status}::notification_status,
        attempts = ${set.attempts === undefined ? sql`attempts` : set.attempts},
        last_error = ${set.lastError === undefined ? sql`last_error` : set.lastError},
        claimed_at = null
      where id = ${id} and status::text in (${sql.join(from.map((s) => sql`${s}`), sql`, `)})
      returning id, template`),
  );
  if (!changed) fail(409, 'MESSAGE_NOT_CHANGEABLE', 'api.staff.messageNotChangeable');
  await withActor(c, (tx) => audit(c, tx, { action, entityType: 'notification', entityId: id, metadata: { template: changed.template } }));
  return c.json({ id, status: set.status });
}

messages.post('/:id/retry', (c) => changeMessage(c, ['failed', 'cancelled'], { status: 'queued', attempts: 0, lastError: null }, 'message.retried'));
messages.post('/:id/cancel', (c) => changeMessage(c, ['queued', 'failed'], { status: 'cancelled' }, 'message.cancelled'));

export const system = new Hono<AppEnv>().use(requireStaff('owner'));

system.get('/', async (c) => {
  const { db } = c.var.deps;
  const jobs = [];
  for (const job of Object.values(JOBS)) {
    const [last] = await db.select().from(jobRun).where(eq(jobRun.name, job.name)).orderBy(desc(jobRun.startedAt)).limit(1);
    const [lastFailure] = await db
      .select()
      .from(jobRun)
      .where(sql`${jobRun.name} = ${job.name} and ${jobRun.ok} = false`)
      .orderBy(desc(jobRun.startedAt))
      .limit(1);
    const [counts] = rows<{ runs: number; failures: number }>(
      await db.execute(sql`select count(*)::int as runs, count(*) filter (where ok = false)::int as failures
                           from job_run where name = ${job.name} and started_at > now() - interval '24 hours'`),
    );
    const view = (run: typeof last) =>
      run ? { startedAt: run.startedAt.toISOString(), finishedAt: isoDate(run.finishedAt), ok: run.ok, summary: run.summary, error: run.error } : null;
    jobs.push({ ...job, last: view(last), lastFailure: view(lastFailure), runs24h: counts!.runs, failures24h: counts!.failures });
  }
  const failing = rows<{ bucket: string; attempts: number; last_error: string | null; created_at: string | Date }>(
    await db.execute(sql`select bucket, attempts, last_error, created_at from storage_deletion where attempts > 0 order by created_at limit 50`),
  );
  const [queued] = rows<{ n: number }>(await db.execute(sql`select count(*)::int as n from storage_deletion`));
  const applied = await appliedMigrations(db);
  return c.json({
    migrations: { applied, expected: EXPECTED_MIGRATIONS },
    jobs,
    fileDeletions: {
      queued: queued!.n,
      failing: failing.map((f) => ({ bucket: f.bucket, attempts: f.attempts, lastError: f.last_error, createdAt: isoDate(f.created_at) })),
    },
    chain: await latestChainCheck(db),
  });
});
