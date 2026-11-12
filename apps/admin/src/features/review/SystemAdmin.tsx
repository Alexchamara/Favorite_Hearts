/**
 * System (owner only; docs/ADMIN-PANEL-PLAN.md, phase admin-5): whether the database has every migration, each
 * background job's last run and failures, file deletions being retried, and the audit check. For the developer when
 * something looks wrong: counts and errors only, never file names or member data.
 */
import { CheckCircle2, XCircle } from 'lucide-react';
import { formatWhen } from '@/lib/format';
import { Card, Loading, Notice } from '@admin/components/shell';
import { errorMessage } from '@admin/lib/api';
import { useSystem } from '@admin/lib/queries';

export function SystemAdmin() {
  const view = useSystem();
  if (view.isPending) return <Loading />;
  if (view.isError) return <Notice tone="error">{errorMessage(view.error)}</Notice>;
  const { migrations, jobs, fileDeletions, chain } = view.data;
  const behind = migrations.applied !== null && migrations.applied < migrations.expected;
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <h3>Database</h3>
        {behind ? (
          <Notice tone="error" title="Migrations missing">
            The database has {migrations.applied} of {migrations.expected} migrations. Ask the developer to run them; until then some screens fail.
          </Notice>
        ) : (
          <p>{migrations.applied === null ? 'The migration count could not be read.' : `All ${migrations.expected} migrations are in place.`}</p>
        )}
        <p className="mt-2 text-sm">
          {chain ? `Audit trail checked ${formatWhen(chain.checkedAt)}: ${chain.ok ? `all ${chain.rows} entries check out` : 'it does NOT check out (see the audit log)'}.` : 'The audit trail has not been checked yet.'}
        </p>
      </Card>
      <Card>
        <h3>Background jobs</h3>
        <ul className="flex flex-col">
          {jobs.map((job) => (
            <li key={job.name} className="m-person-row">
              <div className="m-row-copy">
                <strong className="inline-flex items-center gap-2">
                  {job.last?.ok === false ? <XCircle size={16} aria-label="Failed" /> : job.last ? <CheckCircle2 size={16} aria-label="Worked" /> : null}
                  {job.does}
                </strong>
                <p>
                  {job.name} · {job.every} ·{' '}
                  {job.last ? `last run ${formatWhen(job.last.startedAt)}${job.last.ok === false ? ' (failed)' : job.last.ok === null ? ' (running)' : ''}` : 'not run yet'} · {job.runs24h} run(s),{' '}
                  {job.failures24h} failed in the last day
                </p>
                {job.last?.summary && Object.keys(job.last.summary).length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {Object.entries(job.last.summary)
                      .map(([key, value]) => `${key}: ${String(value)}`)
                      .join(' · ')}
                  </p>
                )}
                {job.lastFailure && (
                  <p className="text-xs">
                    Last failure {formatWhen(job.lastFailure.startedAt)}: {job.lastFailure.error}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <h3>File deletions</h3>
        <p>
          {fileDeletions.queued === 0
            ? 'No file deletion is waiting.'
            : `${fileDeletions.queued} file deletion(s) waiting; ${fileDeletions.failing.length} have failed at least once and are retried every 10 minutes.`}
        </p>
        {fileDeletions.failing.length > 0 && (
          <ul className="mt-2 text-sm">
            {fileDeletions.failing.map((f, index) => (
              <li key={`${f.createdAt}-${index}`}>
                {f.bucket} · queued {formatWhen(f.createdAt)} · {f.attempts} attempt(s){f.lastError ? ` · ${f.lastError}` : ''}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
