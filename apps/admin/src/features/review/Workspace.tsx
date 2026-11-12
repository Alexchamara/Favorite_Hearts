/**
 * Staff workspace (OWNER-DECISIONS section 10), on the admin site since phase admin-2 (docs/ADMIN-PANEL-PLAN.md):
 * the owner and the backup reviewer review identity documents and reports; the owner also runs payments, plans,
 * payment details and the service switches. Which tabs show follows the role's permissions from the server
 * (GET /api/admin/me); the server refuses every route the role does not have anyway (apps/api/src/admin/policy.ts).
 */
import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ShieldCheck } from 'lucide-react';
import type { DocumentSide, StaffQueueItem, VerificationCaseView } from '@fh/shared';
import { TextAreaField } from '@/components/form/fields';
import { Loading, Notice } from '@admin/components/shell';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, errorMessage, post } from '@admin/lib/api';
import { formatWhen } from '@/lib/format';
import { keys } from '@admin/lib/queries';
import { queryClient } from '@admin/lib/query-client';
import { ENGLISH_LABELS } from '@/features/profile/options';
import { AuditLog } from './AuditLog';
import { MembersAdmin } from './MembersAdmin';
import { PaymentDetailsAdmin } from './PaymentDetailsAdmin';
import { PaymentsQueue } from './PaymentsQueue';
import { PhotosQueue } from './PhotosQueue';
import { PlansAdmin } from './PlansAdmin';
import { MessagesAdmin } from './MessagesAdmin';
import { Overview } from './Overview';
import { ReportsQueue } from './ReportsQueue';
import { RulesAdmin } from './RulesAdmin';
import { SystemAdmin } from './SystemAdmin';
import { ServiceAdmin } from './ServiceAdmin';
import { TeamAdmin } from './TeamAdmin';
import { Empty } from './Empty';

const { documentLabels } = ENGLISH_LABELS;

export type Area =
  | 'overview'
  | 'documents'
  | 'reports'
  | 'photos'
  | 'members'
  | 'payments'
  | 'plans'
  | 'details'
  | 'service'
  | 'team'
  | 'rules'
  | 'audit'
  | 'messages'
  | 'system';

type Group = { value: string; label: string; areas: { value: Area; label: string; ownerOnly?: boolean }[] };

/** Six groups, so the tabs fit on one line; a group with several areas shows a second row of tabs. */
const GROUPS: Group[] = [
  { value: 'overview', label: 'Overview', areas: [{ value: 'overview', label: 'Overview' }] },
  {
    value: 'review',
    label: 'Review',
    areas: [
      { value: 'documents', label: 'Identity documents' },
      { value: 'reports', label: 'Reports' },
      { value: 'photos', label: 'Photos' },
    ],
  },
  { value: 'members', label: 'Members', areas: [{ value: 'members', label: 'Members' }] },
  {
    value: 'money',
    label: 'Money',
    areas: [
      { value: 'payments', label: 'Payments', ownerOnly: true },
      { value: 'plans', label: 'Plans', ownerOnly: true },
      { value: 'details', label: 'Payment details', ownerOnly: true },
    ],
  },
  {
    value: 'settings',
    label: 'Settings',
    areas: [
      { value: 'service', label: 'Service switches', ownerOnly: true },
      { value: 'team', label: 'Team', ownerOnly: true },
      { value: 'rules', label: 'Rules', ownerOnly: true },
    ],
  },
  {
    value: 'records',
    label: 'Records',
    areas: [
      { value: 'audit', label: 'Audit log' },
      { value: 'messages', label: 'Emails', ownerOnly: true },
      { value: 'system', label: 'System', ownerOnly: true },
    ],
  },
];

/**
 * The demo's private review workspace (SCREEN-049): heading, the rules in a note, then the areas in groups. Identity
 * documents, reports, photos and members: both roles (section 10). Money, settings, emails and the system screen are
 * the owner's alone; the backup reviewer never sees those tabs, and the server refuses them anyway.
 */
export function StaffWorkspace({ role }: { role: 'owner' | 'backup_reviewer' }) {
  const owner = role === 'owner';
  const [area, setArea] = useState<Area>('overview');
  const groups = GROUPS.map((group) => ({ ...group, areas: group.areas.filter((item) => owner || !item.ownerOnly) })).filter((group) => group.areas.length);
  const current = groups.find((group) => group.areas.some((item) => item.value === area)) ?? groups[0]!;
  return (
    <>
      <div className="m-page-heading">
        <div>
          <span className="m-kicker uppercase">Private review workspace</span>
          <h1>Trust deserves attention.</h1>
          <p>{owner ? 'Owner' : 'Backup reviewer'}: review what members sent, and decide each case yourself.</p>
        </div>
      </div>
      <div className="m-note">
        <ShieldCheck size={21} aria-hidden="true" />
        <span>
          Every document, receipt and reported item you open is logged. Accepting a document gives the badge
          “identity document reviewed”, nothing more.
          {owner && ' Approve a payment only after you find the transfer in the real bank, Wise or PayPal statement.'}
        </span>
      </div>
      <Tabs value={current.value} onValueChange={(value) => setArea(groups.find((group) => group.value === value)!.areas[0]!.value)} className="m-tabs">
        <TabsList aria-label="Workspace">
          {groups.map((group) => (
            <TabsTrigger key={group.value} value={group.value}>
              {group.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {current.areas.length > 1 && (
        <Tabs value={area} onValueChange={(value) => setArea(value as Area)} className="m-tabs">
          <TabsList aria-label={current.label}>
            {current.areas.map((item) => (
              <TabsTrigger key={item.value} value={item.value}>
                {item.value === 'audit' && !owner ? 'My activity' : item.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}
      {area === 'overview' && <Overview owner={owner} go={setArea} />}
      {area === 'documents' && <ReviewQueue />}
      {area === 'reports' && <ReportsQueue />}
      {area === 'photos' && <PhotosQueue />}
      {area === 'members' && <MembersAdmin owner={owner} />}
      {owner && area === 'payments' && <PaymentsQueue />}
      {owner && area === 'plans' && <PlansAdmin />}
      {owner && area === 'details' && <PaymentDetailsAdmin />}
      {owner && area === 'service' && <ServiceAdmin />}
      {owner && area === 'team' && <TeamAdmin />}
      {owner && area === 'rules' && <RulesAdmin />}
      {area === 'audit' && <AuditLog owner={owner} />}
      {owner && area === 'messages' && <MessagesAdmin />}
      {owner && area === 'system' && <SystemAdmin />}
    </>
  );
}

const statuses = [
  ['pending', 'Waiting'],
  ['approved', 'Accepted'],
  ['rejected', 'Not accepted'],
] as const;

function useCases(status: VerificationCaseView['status']) {
  return useQuery({
    queryKey: keys.staffQueue(status),
    queryFn: async () => (await api<{ cases: StaffQueueItem[] }>(`/staff/verification?status=${status}`)).cases,
  });
}

const caseName = (item: StaffQueueItem) => (item.subject.accountDeleted ? 'Deleted account' : item.subject.name || 'Unnamed account');

/** The demo's identity review queue: one .m-person-row per case; the case opens in a dialog. */
function ReviewQueue() {
  const [status, setStatus] = useState<VerificationCaseView['status']>('pending');
  const [selected, setSelected] = useState<string | null>(null);
  const queue = useCases(status);
  const current = queue.data?.find((item) => item.id === selected) ?? null;
  return (
    <div className="m-surface">
      <h3>Identity review queue</h3>
      <p>Compare the document with the account details. Badges only ever say “identity document reviewed”.</p>
      <Tabs value={status} onValueChange={(value) => { setStatus(value as typeof status); setSelected(null); }} className="m-tabs">
        <TabsList aria-label="Show cases">
          {statuses.map(([value, label]) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {queue.isPending ? (
        <Loading />
      ) : queue.isError ? (
        <Notice tone="error">{errorMessage(queue.error)}</Notice>
      ) : queue.data.length === 0 ? (
        <Empty title={status === 'pending' ? 'Nothing awaiting identity review.' : 'Nothing here.'} text="Documents members send for review appear here." />
      ) : (
        queue.data.map((item) => (
          <div className="m-person-row" key={item.id}>
            <div className="m-row-copy">
              <strong>{caseName(item)}</strong>
              <p>
                {documentLabels[item.documentType]} · sent {formatWhen(item.submittedAt)}
              </p>
            </div>
            <button type="button" className="m-btn m-secondary" onClick={() => setSelected(item.id)}>
              {item.status === 'pending' ? 'Review' : 'Open'}
            </button>
          </div>
        ))
      )}
      <Dialog open={!!current} onOpenChange={(open) => { if (!open) setSelected(null); }}>
        <DialogContent>
          {current && (
            <>
              <DialogHeader>
                <span className="m-kicker uppercase">Identity review</span>
                <DialogTitle>{caseName(current)}</DialogTitle>
                <DialogDescription>
                  {documentLabels[current.documentType]} · sent {formatWhen(current.submittedAt)}
                </DialogDescription>
              </DialogHeader>
              <CaseDetail key={current.id} item={current} />
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

const sideNames: Record<DocumentSide, string> = { front: 'Front', back: 'Back', selfie: 'Selfie holding the document' };

function DocumentSideView({ item, side }: { item: StaffQueueItem; side: DocumentSide }) {
  const [image, setImage] = useState<string | null>(null);
  const show = useMutation({
    mutationFn: () => api<{ url: string }>(`/staff/verification/${item.id}/document?side=${side}`),
    onSuccess: (document) => setImage(document.url),
  });
  const name = item.documentType === 'passport' && side === 'front' ? 'Photo page' : sideNames[side];
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-semibold">{name}</p>
      {image ? (
        <img src={image} alt={`${name} of the ${documentLabels[item.documentType]} submitted by ${item.subject.name || 'the member'}`} className="w-full rounded-[10px] border" />
      ) : (
        <Button variant="outline" className="h-11 self-start" disabled={show.isPending} onClick={() => show.mutate()}>
          Show {name.toLowerCase()} (logged)
        </Button>
      )}
      {show.isError && <Notice tone="error">{errorMessage(show.error)}</Notice>}
    </div>
  );
}

function CaseDetail({ item }: { item: StaffQueueItem }) {
  const [reason, setReason] = useState('');
  const decide = useMutation({
    mutationFn: (decision: 'approved' | 'rejected') =>
      post(`/staff/verification/${item.id}/decision`, decision === 'approved' ? { decision } : { decision, reason }),
    onSuccess: async (_, decision) => {
      toast.success(decision === 'approved' ? 'Accepted.' : 'Not accepted; the member sees your reason.');
      await queryClient.invalidateQueries({ queryKey: ['staff'] });
    },
  });
  const { subject } = item;
  return (
    <div>
      <dl className="grid gap-2 text-sm">
        <div>
          <dt className="inline font-semibold">Document: </dt>
          <dd className="inline">{documentLabels[item.documentType]}</dd>
        </div>
        <div>
          <dt className="inline font-semibold">Email: </dt>
          <dd className="inline">{subject.email ?? 'none'}</dd>
        </div>
        <div>
          <dt className="inline font-semibold">Phone: </dt>
          <dd className="inline">{subject.phone ? `${subject.phone} (${subject.phoneVerified ? 'verified' : 'not verified'})` : 'none'}</dd>
        </div>
        <div>
          <dt className="inline font-semibold">Profiles: </dt>
          <dd className="inline">
            {subject.profiles.length
              ? subject.profiles.map((p) => `${p.displayName ?? 'Untitled'} (${p.role === 'candidate' ? 'own' : 'manages'})`).join(', ')
              : 'none yet'}
          </dd>
        </div>
      </dl>
      <div className="mt-5">
        {!item.evidenceAvailable ? (
          <Notice>The document was deleted under the 90-day rule. The decision is kept.</Notice>
        ) : (
          // Each side is opened on its own, and each look is logged with its side (routes/staff.ts).
          <div className="grid gap-4 sm:grid-cols-2">
            {(item.sides ?? ['front']).map((side) => (
              <DocumentSideView key={side} item={item} side={side} />
            ))}
          </div>
        )}
      </div>
      {item.status === 'pending' ? (
        <div className="mt-6 flex flex-col gap-4">
          {decide.isError && <Notice tone="error">{errorMessage(decide.error)}</Notice>}
          <Button className="h-11 self-start" disabled={decide.isPending} onClick={() => decide.mutate('approved')}>
            Accept: identity document reviewed
          </Button>
          <TextAreaField label="Or, reason it cannot be accepted (the member sees this)" rows={3} maxLength={300} value={reason} onChange={setReason} />
          <Button variant="outline" className="h-11 self-start" disabled={decide.isPending || reason.trim().length < 3} onClick={() => decide.mutate('rejected')}>
            Not accepted
          </Button>
        </div>
      ) : (
        <p className="mt-6 text-sm">
          {item.status === 'approved' ? 'Accepted' : `Not accepted: ${item.decisionReason}`}
          {item.reviewedAt && ` on ${formatWhen(item.reviewedAt)}`}.
        </p>
      )}
    </div>
  );
}
