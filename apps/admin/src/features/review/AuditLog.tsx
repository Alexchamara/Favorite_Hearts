/**
 * The audit trail (docs/ADMIN-PANEL-PLAN.md, phase admin-3). The owner sees every staff and system action, can filter,
 * export a CSV (fresh passkey or code; the export itself is logged) and check that no row was changed or removed. The
 * backup reviewer sees their own actions only ("My activity"). Members appear by a short id, never by name.
 */
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Download, ShieldAlert, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { SelectField, TextField } from '@/components/form/fields';
import { Button } from '@/components/ui/button';
import { formatWhen } from '@/lib/format';
import { Card, Loading, Notice } from '@admin/components/shell';
import { download, errorMessage, post } from '@admin/lib/api';
import { auditQuery, keys, useAudit, useAuditChain, type AuditFilters, type AuditRow, type ChainCheck } from '@admin/lib/queries';
import { queryClient } from '@admin/lib/query-client';
import { Empty } from './Empty';

/** Areas to filter by: the start of the action names (lib/audit.ts callers). */
const AREAS = [
  ['staff.', 'Staff sign-in and accounts'],
  ['verification.', 'Identity documents'],
  ['report.', 'Reports'],
  ['payment', 'Payments and payment details'],
  ['plan', 'Plans and prices'],
  ['operations.', 'Service switches'],
  ['audit.', 'Audit exports and checks'],
  ['retention.', 'Retention sweep'],
] as const;

export function AuditLog({ owner }: { owner: boolean }) {
  const [area, setArea] = useState('');
  const [mine, setMine] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const filters: AuditFilters = { action: area || undefined, actor: owner && mine ? 'me' : undefined, from: from || undefined, to: to || undefined };
  const log = useAudit(filters);
  const exporting = useMutation({
    mutationFn: () => download(`/audit/export?${auditQuery(filters)}`, 'favorite-hearts-audit.csv'),
    onSuccess: () => toast.success('Exported. The export is in the audit trail too.'),
  });
  const rows = log.data?.pages.flatMap((page) => page.events) ?? [];
  return (
    <div className="flex flex-col gap-6">
      {owner && <ChainStatus />}
      <Card>
        <h3>{owner ? 'Audit log' : 'My activity'}</h3>
        <p>
          {owner
            ? 'Every staff action, sign-in and system run, newest first. Nothing here can be edited or deleted.'
            : 'What you did on the admin site, newest first. The owner sees everyone’s.'}
        </p>
        <div className="grid gap-3 sm:grid-cols-4">
          <SelectField label="Area" value={area} onChange={setArea} placeholder="Everything" options={AREAS.map(([value, label]) => ({ value, label }))} />
          <TextField label="From (day)" type="date" value={from} onChange={setFrom} />
          <TextField label="To (day)" type="date" value={to} onChange={setTo} />
          {owner && (
            <SelectField
              label="Who"
              value={mine ? 'me' : 'all'}
              onChange={(value) => setMine(value === 'me')}
              options={[
                { value: 'all', label: 'Everyone' },
                { value: 'me', label: 'Only me' },
              ]}
            />
          )}
        </div>
        {owner && (
          <div className="mt-3">
            <Button variant="outline" className="h-11" disabled={exporting.isPending} onClick={() => exporting.mutate()}>
              <Download size={16} aria-hidden="true" />
              Export these as CSV
            </Button>
            {exporting.isError && <Notice tone="error">{errorMessage(exporting.error)}</Notice>}
          </div>
        )}
        <div className="mt-4">
          {log.isPending ? (
            <Loading />
          ) : log.isError ? (
            <Notice tone="error">{errorMessage(log.error)}</Notice>
          ) : rows.length === 0 ? (
            <Empty title="Nothing matches." text="Try another area or wider days." />
          ) : (
            <ol className="flex flex-col" aria-label="Audit events">
              {rows.map((row) => (
                <AuditItem key={row.seq} row={row} />
              ))}
            </ol>
          )}
          {log.hasNextPage && (
            <Button variant="outline" className="mt-3 h-11" disabled={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
              {log.isFetchingNextPage ? 'Loading…' : 'Show older'}
            </Button>
          )}
        </div>
      </Card>
    </div>
  );
}

const who = (actor: AuditRow['actor']) =>
  actor.kind === 'staff' ? actor.name : actor.kind === 'system' ? 'System' : `${actor.kind === 'member' ? 'Member' : 'Account'} ${actor.id}…`;

function AuditItem({ row }: { row: AuditRow }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="m-person-row">
      <div className="m-row-copy">
        <strong>
          {row.action} <span className="font-normal text-muted-foreground">· {who(row.actor)}</span>
        </strong>
        <p>
          {formatWhen(row.at)} · {row.entityType}
          {row.entityId ? ` ${row.entityId.slice(0, 12)}` : ''}
          {row.reason ? ` · “${row.reason}”` : ''}
        </p>
        {open && (
          <dl className="mt-2 grid gap-1 text-xs">
            <div>
              <dt className="inline font-semibold">Entry: </dt>
              <dd className="inline">#{row.seq}</dd>
            </div>
            {row.network && (
              <div>
                <dt className="inline font-semibold">Network: </dt>
                <dd className="inline">{row.network}</dd>
              </div>
            )}
            {row.browser && (
              <div>
                <dt className="inline font-semibold">Browser: </dt>
                <dd className="inline break-all">{row.browser}</dd>
              </div>
            )}
            {row.requestId && (
              <div>
                <dt className="inline font-semibold">Request: </dt>
                <dd className="inline font-mono">{row.requestId}</dd>
              </div>
            )}
            {row.metadata && (
              <div>
                <dt className="font-semibold">Details:</dt>
                <dd>
                  <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono">{JSON.stringify(row.metadata, null, 2)}</pre>
                </dd>
              </div>
            )}
          </dl>
        )}
      </div>
      <button type="button" className="m-btn m-secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Less' : 'More'}
      </button>
    </li>
  );
}

function ChainStatus() {
  const latest = useAuditChain(true);
  const check = useMutation({
    mutationFn: () => post<{ latest: ChainCheck }>('/audit/chain/check', {}),
    onSuccess: async ({ latest: result }) => {
      queryClient.setQueryData(keys.auditChain, result);
      toast[result.ok ? 'success' : 'error'](result.ok ? 'The audit trail checks out.' : 'The audit trail does not check out.');
    },
  });
  const result = latest.data;
  return (
    <Card>
      <h3>Audit trail check</h3>
      {latest.isPending ? (
        <Loading />
      ) : !result ? (
        <p>Not checked yet. It is checked every night at 02:30 Sri Lanka time.</p>
      ) : result.ok ? (
        <div className="m-note">
          <ShieldCheck size={21} aria-hidden="true" />
          <span>
            All {result.rows} entries check out: none changed, none removed (checked {formatWhen(result.checkedAt)}).
          </span>
        </div>
      ) : (
        <Notice tone="error" title="The audit trail does not check out">
          {result.edited.length} changed, {result.broken.length} unlinked, {result.forked.length} forked
          {result.previousHeadFound ? '' : ', and the newest entries from the last check are missing'} (checked {formatWhen(result.checkedAt)}). Do not
          change anything; follow “Audit trail does not check out” in docs/ADMIN-RUNBOOK.md.
          <ShieldAlert size={18} aria-hidden="true" className="mt-2" />
        </Notice>
      )}
      {check.isError && <Notice tone="error">{errorMessage(check.error)}</Notice>}
      <Button variant="outline" className="mt-3 h-11" disabled={check.isPending} onClick={() => check.mutate()}>
        {check.isPending ? 'Checking…' : 'Check now'}
      </Button>
    </Card>
  );
}
