/**
 * The overview (docs/ADMIN-PANEL-PLAN.md, phase admin-5): what waits, and for how long against the 48-hour promise
 * (OWNER-DECISIONS section 10), and auto-hidden content waiting for a look (section 7). The owner also sees payments,
 * the last security alerts, problems with emails, files and jobs, and the audit check.
 */
import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { formatWhen } from '@/lib/format';
import { Card, Loading, Notice } from '@admin/components/shell';
import { errorMessage } from '@admin/lib/api';
import { useOverview, type QueueStat } from '@admin/lib/queries';
import type { Area } from './Workspace';

const SWITCHES: Record<string, string> = {
  signups_paused: 'New sign-ups paused',
  document_submissions_paused: 'Document submissions paused',
  selfie_required: 'Selfie with the document required',
};
const ALERTS: Record<string, string> = {
  new_device_sign_in: 'New device sign-in',
  account_locked: 'Staff account locked',
  two_factor_changed: 'Two-step login changed',
  passkey_changed: 'Passkey added or removed',
  backup_codes_regenerated: 'New backup codes',
  password_changed: 'Staff password changed',
  staff_invited: 'Staff invited',
  staff_joined: 'Staff joined',
  staff_revoked: 'Staff access removed',
  staff_two_factor_reset: 'Staff two-step login reset',
  payment_details_changed: 'Payment details changed',
  staff_sessions_ended: 'Staff sessions ended',
  audit_chain_broken: 'Audit check failed',
};

const hoursSince = (at: string) => Math.max(0, (Date.now() - new Date(at).getTime()) / 3_600_000);

export function Overview({ owner, go }: { owner: boolean; go: (area: Area) => void }) {
  const view = useOverview();
  if (view.isPending) return <Loading />;
  if (view.isError) return <Notice tone="error">{errorMessage(view.error)}</Notice>;
  const { queues, promiseHours, problems, chain, alerts, switches } = view.data;
  const tiles: { label: string; stat: QueueStat; area: Area; promised: boolean }[] = [
    ...(queues.payments ? [{ label: 'Payment proofs', stat: queues.payments, area: 'payments' as Area, promised: true }] : []),
    ...(queues.residence ? [{ label: 'Country changes', stat: queues.residence, area: 'payments' as Area, promised: false }] : []),
    { label: 'Identity documents', stat: queues.documents, area: 'documents', promised: true },
    { label: 'Open reports', stat: queues.reports, area: 'reports', promised: false },
    { label: 'Profiles hidden by reports', stat: queues.hiddenProfiles, area: 'reports', promised: false },
    { label: 'Photos hidden by reports', stat: queues.hiddenPhotos, area: 'photos', promised: false },
  ];
  const late = tiles.filter((tile) => tile.promised && tile.stat.oldestAt && hoursSince(tile.stat.oldestAt) > promiseHours);
  const on = switches.filter((s) => s.enabled);
  const trouble = problems && (problems.emailsFailed || problems.fileDeletionsFailing || problems.jobsFailedToday || problems.migrationsBehind);
  return (
    <div className="flex flex-col gap-6">
      {late.length > 0 && (
        <Notice tone="warning" title={`Past the ${promiseHours}-hour promise`}>
          {late.map((tile) => tile.label).join(' and ')} {late.length === 1 ? 'has' : 'have'} waited longer than members were told. Consider pausing new
          submissions in Settings while you catch up.
        </Notice>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {tiles.map((tile) => {
          const waited = tile.stat.oldestAt ? hoursSince(tile.stat.oldestAt) : 0;
          const overdue = tile.promised && waited > promiseHours;
          return (
            <button
              key={tile.label}
              type="button"
              onClick={() => go(tile.area)}
              className="m-surface flex flex-col items-start gap-1 text-left"
              data-overdue={overdue || undefined}
            >
              <span className="text-sm">{tile.label}</span>
              <strong className="font-serif text-3xl">{tile.stat.count}</strong>
              <span className={`text-sm ${overdue ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}>
                {tile.stat.count === 0
                  ? 'Nothing waiting'
                  : `Oldest waiting ${waited < 1 ? 'under an hour' : `${Math.floor(waited)} hours`}${tile.promised ? ` (promise: ${promiseHours})` : ''}`}
              </span>
            </button>
          );
        })}
      </div>
      <Card>
        <h3>Service switches</h3>
        {on.length === 0 ? (
          <p>Everything is open: sign-ups and document submissions run normally.</p>
        ) : (
          <ul className="text-sm">
            {on.map((s) => (
              <li key={s.key}>
                <strong>{SWITCHES[s.key] ?? s.key}</strong>
                {s.reason ? ` · “${s.reason}”` : ''}
                {s.updatedAt ? ` · since ${formatWhen(s.updatedAt)}` : ''}
              </li>
            ))}
          </ul>
        )}
        {view.data.suspendedAccounts > 0 && <p className="mt-2 text-sm">{view.data.suspendedAccounts} member account(s) suspended.</p>}
      </Card>
      {owner && problems && (
        <Card>
          <h3>Problems</h3>
          {!trouble ? (
            <div className="m-note">
              <ShieldCheck size={21} aria-hidden="true" />
              <span>No failed emails, file deletions or background jobs in the last day.</span>
            </div>
          ) : (
            <ul className="flex flex-col gap-2 text-sm">
              {problems.migrationsBehind && (
                <li>
                  <AlertTriangle size={15} aria-hidden="true" className="inline" /> The database is missing migrations: ask the developer to run them.
                </li>
              )}
              {problems.emailsFailed > 0 && (
                <li>
                  {problems.emailsFailed} email(s) failed.{' '}
                  <button type="button" className="text-brand underline underline-offset-4" onClick={() => go('messages')}>
                    See emails
                  </button>
                </li>
              )}
              {(problems.jobsFailedToday > 0 || problems.fileDeletionsFailing > 0) && (
                <li>
                  {problems.jobsFailedToday} background job run(s) failed today; {problems.fileDeletionsFailing} file deletion(s) are being retried.{' '}
                  <button type="button" className="text-brand underline underline-offset-4" onClick={() => go('system')}>
                    See system
                  </button>
                </li>
              )}
            </ul>
          )}
          {chain === null ? (
            <p className="mt-3 text-sm">The audit trail has not been checked yet.</p>
          ) : chain && !chain.ok ? (
            <div className="mt-3">
              <Notice tone="error" title="The audit trail does not check out">
                <button type="button" className="underline underline-offset-4" onClick={() => go('audit')}>
                  Open the audit log
                </button>{' '}
                and follow docs/ADMIN-RUNBOOK.md, section 5.
              </Notice>
            </div>
          ) : chain ? (
            <p className="mt-3 text-sm">Audit trail checked {formatWhen(chain.checkedAt)}: all {chain.rows} entries check out.</p>
          ) : null}
        </Card>
      )}
      {owner && alerts && (
        <Card>
          <h3>Latest security alerts</h3>
          <p>The same emails go to the security mailbox. Ask yourself for each: did I expect this? (docs/ADMIN-RUNBOOK.md, section 4)</p>
          {alerts.length === 0 ? (
            <p className="text-sm">None yet.</p>
          ) : (
            <ul className="text-sm">
              {alerts.map((a, index) => (
                <li key={`${a.at}-${index}`}>
                  {formatWhen(a.at)} · <strong>{ALERTS[a.kind] ?? a.kind}</strong>
                  {a.staffName ? ` · ${a.staffName}` : ''}
                  {a.status !== 'sent' ? ` · email ${a.status}` : ''}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
