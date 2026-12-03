/**
 * Recording background job runs (docs/ADMIN-PANEL-PLAN.md, phase admin-5): each run gets a `job_run` row with its
 * counts or its error, so the owner sees on the admin site's System screen what ran, what failed and when. The job's
 * own result is returned and its error rethrown, so pg-boss still marks a failed run failed (and retries it).
 */
import { eq, lt } from 'drizzle-orm';
import { jobRun } from '../db/schema/operations.ts';
import type { Db } from '../db/types.ts';

export const JOB_RUN_KEEP_DAYS = 30;

/** Every background job (the pg-boss queue names, jobs/boss.ts), with what it does and how often, for the System screen. */
export const JOBS = {
  documentsPurge: { name: 'documents.purge', does: 'Deletes identity documents 90 days after the decision', every: 'daily, 02:00 Sri Lanka time' },
  retentionSweep: { name: 'retention.sweep', does: 'Removes what was kept 6 months after a deletion', every: 'daily, 02:15 Sri Lanka time' },
  auditChain: { name: 'audit.chain_check', does: 'Checks no audit entry was changed or removed', every: 'daily, 02:30 Sri Lanka time' },
  storageCleanup: { name: 'storage.cleanup', does: 'Retries file deletions and removes old document drafts', every: 'every 10 minutes' },
  notificationsSend: { name: 'notifications.send', does: 'Sends queued emails', every: 'every 2 minutes' },
  planExpiry: { name: 'plans.expiry_warnings', does: 'Queues plan expiry emails', every: 'daily, 09:00 Sri Lanka time' },
  consentConnections: { name: 'consent.connections_end', does: 'Ends connections once the grace after a withdrawn consent has passed', every: 'daily, 03:00 Sri Lanka time' },
} as const;

/** A job's result reduced to what the screen shows: numbers, true/false and short strings, never nested data. */
function summarise(result: unknown): Record<string, unknown> | null {
  if (!result || typeof result !== 'object') return typeof result === 'number' ? { count: result } : null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(result)) {
    if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'string' && value.length <= 64) out[key] = value;
    else if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [inner, v] of Object.entries(value)) if (typeof v === 'number' || typeof v === 'boolean') out[`${key}.${inner}`] = v;
    } else if (Array.isArray(value)) out[key] = value.length;
  }
  return out;
}

export async function recordRun<T>(db: Db, name: string, run: () => Promise<T>): Promise<T> {
  const [row] = await db.insert(jobRun).values({ name }).returning({ id: jobRun.id });
  try {
    const result = await run();
    await db.update(jobRun).set({ finishedAt: new Date(), ok: true, summary: summarise(result) }).where(eq(jobRun.id, row!.id));
    return result;
  } catch (err) {
    await db
      .update(jobRun)
      .set({ finishedAt: new Date(), ok: false, error: ((err as Error).message ?? String(err)).slice(0, 500) })
      .where(eq(jobRun.id, row!.id));
    throw err;
  }
}

export async function pruneJobRuns(db: Db): Promise<number> {
  const removed = await db
    .delete(jobRun)
    .where(lt(jobRun.startedAt, new Date(Date.now() - JOB_RUN_KEEP_DAYS * 86_400_000)))
    .returning({ id: jobRun.id });
  return removed.length;
}
