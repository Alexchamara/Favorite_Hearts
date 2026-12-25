/**
 * The owner's payments (OWNER-DECISIONS section 9; the backup reviewer never sees this, and the server refuses
 * them anyway). Payments waiting for a decision come first, oldest receipt first. Approve only after finding the
 * transfer in the real bank, Wise or PayPal statement: the receipt image alone is not enough. Every look at a
 * receipt and every decision is written to the audit trail.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { REFUND_CONSEQUENCES, REFUND_REASONS, type MoneyAmount, type OwnerPaymentDetail, type OwnerPaymentItem, type PlanChange, type ResidenceFlag } from '@fh/shared';
import { Confirm } from '@/components/confirm';
import { CheckboxField, SelectField, TextAreaField, TextField } from '@/components/form/fields';
import { ArrowUpRight } from 'lucide-react';
import { Card, Loading, Notice } from '@admin/components/shell';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api, del, errorMessage, patch, post } from '@admin/lib/api';
import { formatMoney, formatWhen, waitedFor } from '@/lib/format';
import { useOwnerPayment, useOwnerPayments, useOwnerPlans, useOwnerProfilePlan } from '@admin/lib/queries';
import { queryClient } from '@admin/lib/query-client';
import { Empty } from './Empty';
import { ResidenceRequests, ResidenceReview, residenceProblem, wrongCurrency } from './Residence';
import { ENGLISH_BILLING, type PaymentStatus, type RefundReason } from '@/features/billing/labels';

const { channelLabels, countryName, refundReasonLabels, termText } = ENGLISH_BILLING;

/** As the owner sees them. */
const statusLabels: Record<PaymentStatus, string> = {
  awaiting_proof: 'No receipt yet',
  pending_review: 'To review',
  held: 'Held: waiting for the member',
  approved: 'Approved',
  rejected: 'Rejected',
  refunded: 'Refunded',
  cancelled: 'Cancelled by the member',
};
/** The unpaid ownership fees were cancelled when taking over became free, not by the member. */
const statusLabel = (item: Pick<OwnerPaymentItem, 'product' | 'status'>) =>
  item.product === 'ownership' && item.status === 'cancelled' ? 'Cancelled' : statusLabels[item.status];

const filters: { value: string; label: string }[] = [
  { value: 'waiting', label: 'Needs a decision (to review or held)' },
  { value: 'pending_review', label: statusLabels.pending_review },
  { value: 'held', label: 'Held' },
  { value: 'awaiting_proof', label: statusLabels.awaiting_proof },
  { value: 'approved', label: statusLabels.approved },
  { value: 'rejected', label: statusLabels.rejected },
  { value: 'refunded', label: statusLabels.refunded },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'all', label: 'All payments' },
];

const consequenceLabels: Record<(typeof REFUND_CONSEQUENCES)[number], string> = {
  end_plan: 'End the plan this payment bought, now',
  keep_plan: 'Keep the plan',
};

const approveLabels = {
  plan: 'Approve and start the plan',
  // It starts now, or waits for the one that runs: the line above the button says which.
  boost: 'Approve the Boost',
};

/** Taking a profile over is free since pricing v1.1: a fee that was already sent is returned, never approved. */
const feeToReturn = (item: Pick<OwnerPaymentItem, 'product' | 'status'>) =>
  item.product === 'ownership' && (item.status === 'pending_review' || item.status === 'held');

/** What a refund does to something that is not a plan; the owner has no choice to make. */
const refundEffects = {
  boost: 'If this Boost is still running, it stops now.',
  ownership: 'The profile stays with its candidate.',
};

/** Days and their value, as in "40 unused days (worth LKR 2,217)". */
function lostText(days: number, values: MoneyAmount[]): string {
  const worth = values.map((v) => formatMoney(v.amountMinor, v.currency)).join(' + ');
  return `${days} unused day${days === 1 ? '' : 's'}${worth ? ` (worth ${worth})` : ''}`;
}

/** What approving this plan payment does now. */
function changeEffect({ kind, startsAt, lostDays, lostValues }: PlanChange): string {
  if (kind === 'renewal' && startsAt) {
    return new Date(startsAt) > new Date()
      ? `A renewal: the new term starts on ${formatWhen(startsAt)}, when the current one ends. Nothing is lost.`
      : `A renewal sent in time: the new term counts from ${formatWhen(startsAt)}, when the old one ended.`;
  }
  if (kind === 'upgrade') return `An upgrade: it replaces the current plan, and a renewal that waits, now. The member loses ${lostText(lostDays, lostValues)}.`;
  return 'The plan starts now.';
}

/** Why a Boost ended early. */
const END_REASONS = {
  owner: 'by the owner',
  refund: 'refunded',
  engaged_or_married: 'marked engaged or married',
  violation: 'a report was upheld',
  plan_ended: 'its plan ended',
} as const;

function approvedText(item: OwnerPaymentItem, endsAt: string, startsAt: string): string {
  if (item.product === 'boost') {
    return new Date(startsAt) > new Date()
      ? `Approved. The Boost waits: it runs from ${formatWhen(startsAt)} to ${formatWhen(endsAt)}.`
      : `Approved. The Boost runs until ${formatWhen(endsAt)}.`;
  }
  return new Date(startsAt) > new Date()
    ? `Approved. The renewal waits: it runs from ${formatWhen(startsAt)} to ${formatWhen(endsAt)}.`
    : `Approved. The plan runs until ${formatWhen(endsAt)}.`;
}

/** A payment started before pricing v1.1 was quoted in months and still runs calendar months. */
const quotedTerm = ({ termDays, termMonths }: OwnerPaymentItem['plan']) =>
  termDays !== null ? termText(termDays) : `${termMonths ?? '?'} calendar month${termMonths === 1 ? '' : 's'}`;

function flagText(flag: ResidenceFlag, item: OwnerPaymentItem): string {
  switch (flag) {
    case 'profile_country_differs':
      return `The profile says the candidate lives in ${countryName(item.profile.countryCode)}, but the payer declared ${countryName(item.residenceCountry)}.`;
    case 'phone_country_differs':
      return item.residenceCountry === 'LK'
        ? 'The payer declared Sri Lanka, but their phone number is not a Sri Lankan (+94) number.'
        : `The payer declared ${countryName(item.residenceCountry)}, but their phone number is Sri Lankan (+94).`;
    default:
      return 'No country of residence was declared.';
  }
}

const refresh = () => queryClient.invalidateQueries({ queryKey: ['owner'] });

/**
 * The demo's payment proof queue: filters, then a table of payments; "Review" opens the payment in the demo's
 * "Review the proof." dialog. A payment just decided may leave the list, but its dialog stays open.
 */
export function PaymentsQueue() {
  const [status, setStatus] = useState('waiting');
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<OwnerPaymentItem | null>(null);
  const list = useOwnerPayments(status, query);
  function search(event: FormEvent) {
    event.preventDefault();
    setQuery(typed.trim());
  }
  return (
    <div className="m-surface">
      <ResidenceRequests />
      <h3>Payment proof queue</h3>
      <p>
        Approve a payment only after you find the transfer in the real bank, Wise or PayPal statement. A receipt image
        alone is not enough.
      </p>
      <div className="my-5 flex flex-col gap-3 sm:flex-row sm:items-end">
        <SelectField
          label="Show"
          className="sm:w-72"
          value={status}
          placeholder="Choose…"
          onChange={(value) => setStatus(value || 'waiting')}
          options={filters}
        />
        <form onSubmit={search} className="flex flex-1 items-end gap-2">
          <TextField label="Find by reference or statement line" className="flex-1" value={typed} onChange={setTyped} placeholder="FH7K3M9P" />
          <Button type="submit" variant="outline" className="h-[46px]">
            Find
          </Button>
        </form>
      </div>
      {query && (
        <p className="mb-4 text-sm">
          Showing payments matching <strong>{query}</strong>.{' '}
          <button type="button" className="m-text" onClick={() => { setQuery(''); setTyped(''); }}>
            Clear
          </button>
        </p>
      )}
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <Notice tone="error">{errorMessage(list.error)}</Notice>
      ) : list.data.length === 0 ? (
        <Empty title={status === 'waiting' && !query ? 'Nothing waiting for review.' : 'Nothing here.'} text="Payments members start appear here, oldest receipt first." />
      ) : (
        <div className="m-table-scroll">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Member / reference</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>
                    <strong>{item.profile.displayName ?? 'Deleted profile'}</strong>
                    <p className="font-mono">{item.reference}</p>
                  </TableCell>
                  <TableCell>{productLabel(item)}</TableCell>
                  <TableCell>{formatMoney(item.amountMinor, item.currency)}</TableCell>
                  <TableCell>
                    <span className="m-tag">{statusLabel(item)}</span>
                    {feeToReturn(item) && <p><strong>Free now: refund it</strong></p>}
                    {(item.status === 'pending_review' || item.status === 'held') && item.proofSubmittedAt && <p>waiting {waitedFor(item.proofSubmittedAt)}</p>}
                    {(item.status === 'pending_review' || item.status === 'held') && !feeToReturn(item) && residenceProblem(item) && <p><strong>Check residence</strong></p>}
                  </TableCell>
                  <TableCell>
                    <button type="button" className="m-text" onClick={() => setSelected(item)}>
                      {item.status === 'pending_review' || item.status === 'held' ? 'Review proof' : 'Open'}
                      <ArrowUpRight size={14} aria-hidden="true" />
                    </button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <Dialog open={!!selected} onOpenChange={(open) => { if (!open) setSelected(null); }}>
        <DialogContent>
          {selected && (
            <>
              <DialogHeader>
                <span className="m-kicker uppercase">Payment review</span>
                <DialogTitle>Review the proof.</DialogTitle>
                <DialogDescription>
                  <span className="font-mono">{selected.reference}</span> · {formatMoney(selected.amountMinor, selected.currency)} ·{' '}
                  {productLabel(selected)}
                </DialogDescription>
              </DialogHeader>
              <PaymentDetail key={selected.id} id={selected.id} />
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="inline font-semibold">{label}: </dt>
      <dd className="inline">{children}</dd>
    </div>
  );
}

function PaymentDetail({ id }: { id: string }) {
  const detail = useOwnerPayment(id);
  const [showPlan, setShowPlan] = useState(false);
  if (detail.isPending) return <Loading />;
  if (detail.isError) return <Notice tone="error">{errorMessage(detail.error)}</Notice>;
  const item = detail.data;
  const open = item.status === 'pending_review' || item.status === 'held';
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <span className="m-tag">{statusLabel(item)}</span>
        <dl className="mt-4 grid gap-2 text-sm">
          {item.product === 'plan' ? (
            <Row label="Plan">
              {item.plan.name ?? item.plan.id} ({quotedTerm(item.plan)}, level {item.plan.level ?? '?'})
              {item.changeKind && item.changeKind !== 'new' && `: ${item.changeKind}${item.lostDays ? `, the member accepted losing ${lostText(item.lostDays, item.lostValues)}` : ''}`}
            </Row>
          ) : (
            <Row label="Buys">
              {productLabel(item)}
              {item.promotion &&
                ` · runs ${formatWhen(item.promotion.startsAt)} to ${formatWhen(item.promotion.endsAt)}${item.promotion.endedAt ? ` (ended ${formatWhen(item.promotion.endedAt)}${item.promotion.endReason ? `: ${END_REASONS[item.promotion.endReason]}` : ''})` : ''}`}
            </Row>
          )}
          <Row label="Paid by">{channelLabels[item.channel]}</Row>
          <Row label="Payer">
            {item.payer.deleted ? 'Deleted account (payment kept for the retention period)' : item.payer.name || 'Unnamed account'}
            {item.payer.email && ` · ${item.payer.email}`}
            {item.payer.phone && ` · ${item.payer.phone}`}
          </Row>
          <Row label="Profile">
            {item.profile.displayName ?? 'Deleted profile'}
            {item.profile.countryCode && ` (lives in ${countryName(item.profile.countryCode)})`}
          </Row>
          <Row label="Country when it started">{countryName(item.residenceCountry)}</Row>
          <Row label="Started">{formatWhen(item.createdAt)}</Row>
          {item.proofSubmittedAt && <Row label="First receipt">{formatWhen(item.proofSubmittedAt)}</Row>}
          {item.settlementRef && <Row label="Statement line">{item.settlementRef}</Row>}
          {item.refundReason && <Row label="Refund reason">{refundReasonLabels[item.refundReason]}</Row>}
          {item.message && <Row label="Message to the member">{item.message}</Row>}
        </dl>
        {item.residenceFlags.length > 0 && (
          <div className="mt-4">
            <Notice tone="warning" title="Check the price band">
              <ul className="list-disc pl-5">
                {item.residenceFlags.map((flag) => (
                  <li key={flag}>{flagText(flag, item)}</li>
                ))}
              </ul>
              <p className="mt-2">
                This is for you to judge, not a reason to reject on its own: a Sri Lankan NIC does not show where someone
                lives. Compare it with the payment source when you confirm the country below.
              </p>
            </Notice>
          </div>
        )}
        {open && item.changeNow?.kind === 'blocked' && (
          <div className="mt-4">
            <Notice tone="error" title="This payment cannot be approved now">
              {item.changeNow.reason === 'downgrade'
                ? 'The profile now has a higher plan, so this would be a downgrade. Reject or refund it instead.'
                : item.changeNow.reason === 'plan_unavailable'
                  ? 'The plan this payment is for no longer exists. Reject or refund it instead.'
                  : 'An approved renewal already waits for this profile, and only one can wait. Refund this payment, or hold it until the waiting term starts.'}
            </Notice>
          </div>
        )}
      </Card>

      <Receipts item={item} />
      {item.residence && item.payer.userId && item.product !== 'ownership' && (
        <Card>
          <h3 className="font-serif text-xl">Where the payer lives</h3>
          <div className="mt-3">
            <ResidenceReview userId={item.payer.userId} residence={item.residence} />
          </div>
        </Card>
      )}
      <Decisions item={item} />
      <OwnerNote item={item} />

      <Card>
        <h3 className="font-serif text-xl">Profile plan</h3>
        {!item.profile.id ? (
          <p className="mt-2 text-sm text-muted-foreground">The profile was deleted.</p>
        ) : showPlan ? (
          <ProfilePlan profileId={item.profile.id} />
        ) : (
          <Button variant="outline" className="mt-3 h-11" onClick={() => setShowPlan(true)}>
            Show the plan history, grant or end a plan
          </Button>
        )}
      </Card>

      {item.history.length > 0 && (
        <Card>
          <h3 className="font-serif text-xl">History</h3>
          <ul className="mt-3 flex flex-col gap-1 text-sm">
            {item.history.map((entry, index) => (
              <li key={index}>
                {formatWhen(entry.createdAt)}: {entry.action.replace('payment.', '').replace('_', ' ')}
                {entry.reason && ` (${entry.reason})`}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function Receipts({ item }: { item: OwnerPaymentDetail }) {
  const [shown, setShown] = useState<Record<string, string>>({});
  const show = useMutation({
    mutationFn: (proofId: string) => api<{ url: string }>(`/owner/payments/${item.id}/proofs/${proofId}`),
    onSuccess: (link, proofId) => setShown((current) => ({ ...current, [proofId]: link.url })),
  });
  return (
    <Card>
      <h3 className="font-serif text-xl">Receipts</h3>
      {item.proofs.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">No receipt yet.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-4">
          {item.proofs.map((proof, index) => (
            <li key={proof.id} className="flex flex-col gap-2 text-sm">
              <p>
                Receipt {index + 1}, sent {formatWhen(proof.uploadedAt)}
              </p>
              {shown[proof.id] ? (
                <img src={shown[proof.id]} alt={`Receipt ${index + 1} for payment ${item.reference}`} className="w-full rounded-[10px] border" />
              ) : (
                <Button variant="outline" className="h-11 self-start" disabled={show.isPending} onClick={() => show.mutate(proof.id)}>
                  Show receipt {index + 1} (logged)
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {show.isError && (
        <div className="mt-3">
          <Notice tone="error">{errorMessage(show.error)}</Notice>
        </div>
      )}
    </Card>
  );
}

function Decisions({ item }: { item: OwnerPaymentDetail }) {
  if (feeToReturn(item)) {
    return (
      <>
        <Notice tone="warning" title="Refund this payment">
          Taking over a profile is free now, so this fee cannot be approved. If the transfer is in the real statement, send the
          money back and record the refund here. If it never arrived, reject the payment. The profile passes to its candidate when their checks are
          approved, whatever you decide here.
        </Notice>
        <RefundForm item={item} />
        <HoldOrReject item={item} />
      </>
    );
  }
  const open = item.status === 'pending_review' || item.status === 'held';
  if (open) {
    return (
      <>
        <ApproveForm item={item} />
        <HoldOrReject item={item} />
        <RefundForm item={item} />
      </>
    );
  }
  if (item.status === 'approved') {
    return (
      <>
        <RefundForm item={item} />
        <SettlementCorrection item={item} />
      </>
    );
  }
  if (item.status === 'refunded') return <SettlementCorrection item={item} />;
  if (item.status === 'awaiting_proof' || item.status === 'cancelled') return <NoReceiptActions item={item} />;
  return null;
}

function ApproveForm({ item }: { item: OwnerPaymentDetail }) {
  const [settlement, setSettlement] = useState('');
  const [found, setFound] = useState(false);
  const approve = useMutation({
    mutationFn: () => post<{ status: string; startsAt: string; endsAt: string }>(`/owner/payments/${item.id}/approve`, { settlementRef: settlement }),
    onSuccess: async (result) => {
      toast.success(result.status === 'already_approved' ? 'It was already approved; nothing changed.' : approvedText(item, result.endsAt, result.startsAt));
      await refresh();
    },
  });
  const problem = residenceProblem(item);
  const blocked = item.changeNow?.kind === 'blocked' || problem !== null;
  return (
    <Card>
      <h3 className="font-serif text-xl">Approve</h3>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          approve.mutate();
        }}
        className="mt-3 flex flex-col gap-4"
      >
        {problem && <Notice tone="warning" title="Not yet">{problem}</Notice>}
        {approve.isError && <Notice tone="error">{errorMessage(approve.error)}</Notice>}
        <TextField
          label="Statement line or transaction ID"
          hint={`From the real statement, for ${formatMoney(item.amountMinor, item.currency)} with reference ${item.reference}. Each line can be used for one payment only.`}
          value={settlement}
          onChange={setSettlement}
          maxLength={100}
        />
        <CheckboxField
          checked={found}
          onChange={setFound}
          label="I found this transfer in the real bank, Wise or PayPal statement, with the right amount and reference."
        />
        {item.changeNow && !blocked && (
          <p className="text-sm text-muted-foreground">
            {changeEffect(item.changeNow)}
          </p>
        )}
        {item.changeNow && item.changeNow.lostDays > (item.lostDays ?? 0) && (
          <Notice tone="warning" title="More is lost than the member accepted">
            They accepted losing {item.lostDays ? lostText(item.lostDays, item.lostValues) : 'nothing'}. Ask them before you approve.
          </Notice>
        )}
        {item.product !== 'plan' && (
          <p className="text-sm text-muted-foreground">
            {`${item.boostNow && new Date(item.boostNow.startsAt) > new Date() ? `The Boost waits for the one that runs, and starts on ${formatWhen(item.boostNow.startsAt)}` : 'The Boost starts now'}. It runs for ${item.durationHours ?? '?'} hours.`}
          </p>
        )}
        {item.boostNow?.hidden && (
          <Notice tone="warning" title="Members cannot see this profile now">
            {item.boostNow.hidden === 'reports'
              ? 'It is hidden by reports. Decide them first: if a report is upheld, its Boosts end; if the profile is shown again, the Boost gets the hidden time back.'
              : 'The member paused it. The Boost’s time runs all the same.'}
          </Notice>
        )}
        <Button type="submit" className="h-11 self-start" disabled={blocked || !found || settlement.trim().length < 3 || approve.isPending}>
          {approve.isPending ? 'Approving…' : item.changeNow?.kind === 'renewal' ? 'Approve the renewal' : approveLabels[item.product as keyof typeof approveLabels]}
        </Button>
      </form>
    </Card>
  );
}

/** An ownership fee can only be rejected here: more receipts would change nothing. */
function HoldOrReject({ item }: { item: OwnerPaymentDetail }) {
  const canHold = item.product !== 'ownership';
  const [message, setMessage] = useState('');
  const hold = useMutation({
    mutationFn: () => post(`/owner/payments/${item.id}/hold`, { message }),
    onSuccess: async () => {
      toast.success('Held. The member sees your message and can send another receipt.');
      setMessage('');
      await refresh();
    },
  });
  const reject = useMutation({
    mutationFn: () => post(`/owner/payments/${item.id}/reject`, { reason: message }),
    onSuccess: async () => {
      toast.success(
        !canHold
          ? 'Rejected. The member sees your reason.'
          : wrongCurrency(item)
          ? 'Rejected. The member sees your reason and can start a new payment.'
          : 'Rejected. The member sees your reason and can send a new receipt or start a new payment.',
      );
      setMessage('');
      await refresh();
    },
  });
  const error = hold.error ?? reject.error;
  const ready = message.trim().length >= 5;
  return (
    <Card>
      <h3 className="font-serif text-xl">{canHold ? 'Hold or reject' : 'Reject'}</h3>
      <div className="mt-3 flex flex-col gap-4">
        {error && <Notice tone="error">{errorMessage(error)}</Notice>}
        <TextAreaField
          label="Message to the member"
          hint={canHold ? 'Hold: what you need, for example a clearer receipt. Reject: why the payment cannot be accepted.' : 'Why there is nothing to refund, for example that the transfer never arrived.'}
          rows={3}
          maxLength={500}
          value={message}
          onChange={setMessage}
        />
        <div className="flex flex-wrap gap-3">
          {canHold && (
            <Button variant="outline" className="h-11" disabled={!ready || hold.isPending || reject.isPending} onClick={() => hold.mutate()}>
              Hold and ask for more
            </Button>
          )}
          <Confirm
            title="Reject this payment?"
            action="Reject payment"
            destructive
            onConfirm={() => reject.mutate()}
            trigger={
              <Button variant="destructive" className="h-11" disabled={!ready || hold.isPending || reject.isPending}>
                Reject
              </Button>
            }
          >
            <p>The member sees your reason. {!canHold ? '' : wrongCurrency(item) ? 'They can start a new payment in the right currency.' : 'They can send a new receipt for the same reference, or start a new payment.'}</p>
            <p>Until then this payment is closed.{item.product === 'plan' && ' Any renewal grace it gave ends now.'}</p>
            <p>If you received the money and must return it, refund it instead.</p>
          </Confirm>
        </div>
      </div>
    </Card>
  );
}

function RefundForm({ item }: { item: OwnerPaymentDetail }) {
  const approved = item.status === 'approved';
  // Only a plan leaves the owner a choice: a refunded Boost always stops, and a profile that changed hands stays put.
  const choosesPlan = approved && item.product === 'plan';
  const [reason, setReason] = useState<RefundReason | ''>(feeToReturn(item) ? 'fee_removed' : '');
  const [consequence, setConsequence] = useState<(typeof REFUND_CONSEQUENCES)[number] | ''>(choosesPlan ? '' : 'keep_plan');
  const [settlement, setSettlement] = useState('');
  const [message, setMessage] = useState('');
  const refund = useMutation({
    mutationFn: () =>
      post<{ planEnded: boolean; renewalRemoved: boolean; renewalEndsAt: string | null }>(`/owner/payments/${item.id}/refund`, {
        reason,
        consequence,
        ...(approved ? {} : { settlementRef: settlement }),
        ...(message.trim() ? { message } : {}),
      }),
    onSuccess: async (result) => {
      toast.success(
        result.renewalRemoved
          ? 'Refund recorded and the renewal removed. The current plan stays.'
          : result.renewalEndsAt
            ? `Refund recorded and the plan ended. The renewal that waited started now, until ${formatWhen(result.renewalEndsAt)}.`
            : result.planEnded
              ? 'Refund recorded and the plan ended.'
              : 'Refund recorded.',
      );
      await refresh();
    },
  });
  // A renewal that has not started is only removed; anything else ends, and a renewal behind it starts now.
  const term = item.entitlements.find((e) => e.startsAt);
  const endEffect =
    term?.startsAt && new Date(term.startsAt) > new Date()
      ? 'The renewal this payment bought is removed. The current plan stays.'
      : 'The plan this payment bought ends now. A renewal that waits behind it starts now, for its full length.';
  const ready = reason !== '' && consequence !== '' && (approved || settlement.trim().length >= 3);
  return (
    <Card>
      <h3 className="font-serif text-xl">Refund</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        {feeToReturn(item)
          ? 'Send the money back yourself first; this records it.'
          : 'Only for a duplicate payment, a payment made by mistake, or a failure on our side (section 9). Send the money back yourself first; this records it.'}
      </p>
      <div className="mt-3 flex flex-col gap-4">
        {refund.isError && <Notice tone="error">{errorMessage(refund.error)}</Notice>}
        <SelectField
          label="Reason"
          value={reason}
          onChange={setReason}
          options={REFUND_REASONS.filter((value) => value !== 'fee_removed' || item.product === 'ownership').map((value) => ({ value, label: refundReasonLabels[value] }))}
        />
        {choosesPlan && (
          <SelectField
            label="The plan this payment bought"
            value={consequence}
            onChange={setConsequence}
            options={REFUND_CONSEQUENCES.map((value) => ({ value, label: consequenceLabels[value] }))}
          />
        )}
        {approved && item.product !== 'plan' && (
          <p className="text-sm text-muted-foreground">{refundEffects[item.product]}</p>
        )}
        {!approved && (
          <TextField
            label="Statement line of the money received"
            hint="This payment was never approved, so record the transfer you are returning."
            value={settlement}
            onChange={setSettlement}
            maxLength={100}
          />
        )}
        <TextAreaField label="Message to the member (optional)" rows={2} maxLength={500} value={message} onChange={setMessage} />
        <Confirm
          title="Record this refund?"
          action="Record refund"
          destructive
          onConfirm={() => refund.mutate()}
          trigger={
            <Button variant="outline" className="h-11 self-start" disabled={!ready || refund.isPending}>
              Record refund
            </Button>
          }
        >
          <p>A refunded payment is closed and cannot be approved again.</p>
          {consequence === 'end_plan' && <p>{endEffect}</p>}
          {approved && item.product !== 'plan' && <p>{refundEffects[item.product]}</p>}
        </Confirm>
      </div>
    </Card>
  );
}

function SettlementCorrection({ item }: { item: OwnerPaymentDetail }) {
  const [settlement, setSettlement] = useState('');
  const [reason, setReason] = useState('');
  const correct = useMutation({
    mutationFn: () => post(`/owner/payments/${item.id}/settlement`, { settlementRef: settlement, reason }),
    onSuccess: async () => {
      toast.success('Statement line corrected. The old one is kept in the history.');
      setSettlement('');
      setReason('');
      await refresh();
    },
  });
  return (
    <Card>
      <h3 className="font-serif text-xl">Correct the statement line</h3>
      <div className="mt-3 flex flex-col gap-4">
        {correct.isError && <Notice tone="error">{errorMessage(correct.error)}</Notice>}
        <TextField label="Correct statement line" value={settlement} onChange={setSettlement} maxLength={100} />
        <TextField label="Why it changes" value={reason} onChange={setReason} maxLength={500} />
        <Button
          variant="outline"
          className="h-11 self-start"
          disabled={settlement.trim().length < 3 || reason.trim().length < 5 || correct.isPending}
          onClick={() => correct.mutate()}
        >
          Save correction
        </Button>
      </div>
    </Card>
  );
}

function NoReceiptActions({ item }: { item: OwnerPaymentDetail }) {
  const remove = useMutation({
    mutationFn: () => del(`/owner/payments/${item.id}`),
    onSuccess: async () => {
      toast.success('Payment deleted. The deletion is kept in the audit trail.');
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  return (
    <Card>
      <h3 className="font-serif text-xl">No receipt</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        {item.status === 'cancelled' && item.product === 'ownership' ? 'This payment was cancelled before a receipt was sent.' : item.status === 'cancelled' ? 'The member cancelled this payment before sending a receipt.' : 'The member has not sent a receipt yet.'}{' '}
        A payment without a receipt can be deleted; anything with a receipt or a decision stays on record.
      </p>
      <Confirm
        title="Delete this payment?"
        action="Delete payment"
        destructive
        onConfirm={() => remove.mutate()}
        trigger={
          <Button variant="outline" className="mt-4 h-11" disabled={remove.isPending}>
            Delete payment
          </Button>
        }
      >
        <p>Reference {item.reference} is removed. If money arrives with it later, you will not find it here.</p>
      </Confirm>
    </Card>
  );
}

function OwnerNote({ item }: { item: OwnerPaymentDetail }) {
  const [note, setNote] = useState(item.ownerNote ?? '');
  const save = useMutation({
    mutationFn: () => patch(`/owner/payments/${item.id}`, { ownerNote: note }),
    onSuccess: async () => {
      toast.success('Note saved.');
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  return (
    <Card>
      <h3 className="font-serif text-xl">Your note</h3>
      <div className="mt-3 flex flex-col gap-3">
        <TextAreaField label="Only you see this" rows={3} maxLength={1000} value={note} onChange={setNote} />
        <Button variant="outline" className="h-11 self-start" disabled={save.isPending || note === (item.ownerNote ?? '')} onClick={() => save.mutate()}>
          Save note
        </Button>
      </div>
    </Card>
  );
}

/** What a payment buys, in the owner's words (owner, 2 Dec 2026: plans and Boosts; the ownership fee until pricing v1.1). */
function productLabel(item: Pick<OwnerPaymentItem, 'product' | 'plan' | 'durationHours'>): string {
  if (item.product === 'boost') return `Boost (${item.durationHours ?? '?'} hours)`;
  if (item.product === 'ownership') return 'Ownership fee (old)';
  return item.plan.name ?? item.plan.id ?? 'Plan';
}

const eventLabels: Record<string, string> = {
  grant: 'Plan started',
  replace: 'Plan replaced',
  renewal: 'Renewal added',
  forfeit: 'Ended (engaged or married)',
  refund: 'Ended by refund',
  revoke: 'Ended by the owner',
};

/** Reasons the system records in words; the owner's own reasons are shown as written. */
const reasonLabels: Record<string, string> = {
  payment_approved: 'payment approved',
  suspension_lifted: 'suspension lifted, time given back',
  renewal_brought_forward: 'the term before it was refunded',
  engaged_or_married: 'marked engaged or married',
  ...Object.fromEntries(Object.entries(refundReasonLabels).map(([key, label]) => [key, `refund: ${label.toLowerCase()}`])),
};

function ProfilePlan({ profileId }: { profileId: string }) {
  const view = useOwnerProfilePlan(profileId);
  const plans = useOwnerPlans();
  const [planId, setPlanId] = useState('');
  const [days, setDays] = useState('');
  const [reason, setReason] = useState('');
  const after = async (message: string) => {
    toast.success(message);
    setReason('');
    await refresh();
  };
  const grant = useMutation({
    mutationFn: () => post(`/owner/profiles/${profileId}/plan/grant`, { planId, reason, ...(days ? { days: Number(days) } : {}) }),
    onSuccess: () => after('Plan granted.'),
  });
  const revoke = useMutation({
    mutationFn: () => post(`/owner/profiles/${profileId}/plan/revoke`, { reason }),
    onSuccess: () => after('Plan ended.'),
  });
  if (view.isPending) return <Loading />;
  if (view.isError) return <Notice tone="error">{errorMessage(view.error)}</Notice>;
  const { current, entitlements } = view.data;
  const error = grant.error ?? revoke.error;
  const daysValue = days ? Number(days) : null;
  return (
    <div className="mt-3 flex flex-col gap-4 text-sm">
      <p>
        {current
          ? `${current.planName ?? 'A plan'} until ${formatWhen(current.endsAt)}${current.inGrace ? ' (renewal grace)' : ''}.`
          : 'No active plan.'}
        {current?.renewal &&
          ` Renewal waiting: ${current.renewal.planName ?? 'a plan'} from ${formatWhen(current.renewal.startsAt)} to ${formatWhen(current.renewal.endsAt)}.`}
      </p>
      {entitlements.length > 0 && (
        <ul className="flex flex-col gap-1">
          {entitlements.map((event) => (
            <li key={event.id}>
              {formatWhen(event.createdAt)}: {eventLabels[event.kind] ?? event.kind}
              {event.planId && ` · ${event.planId}`}
              {event.kind === 'renewal' && event.startsAt && ` · from ${formatWhen(event.startsAt)}`}
              {event.endsAt && ` · until ${formatWhen(event.endsAt)}`}
              {event.reason && ` · ${reasonLabels[event.reason] ?? event.reason}`}
            </li>
          ))}
        </ul>
      )}
      {error && <Notice tone="error">{errorMessage(error)}</Notice>}
      <TextField label="Reason (kept in the history)" value={reason} onChange={setReason} maxLength={500} />
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label="Grant a plan without payment"
          value={planId}
          onChange={setPlanId}
          options={(plans.data ?? []).map((plan) => ({ value: plan.id, label: `${plan.name}${plan.active ? '' : ' (retired)'}` }))}
        />
        <TextField
          label="Days (optional)"
          hint="Empty: the plan's own length."
          inputMode="numeric"
          value={days}
          onChange={(value) => setDays(value.replace(/\D/g, '').slice(0, 3))}
        />
      </div>
      {current && planId && (
        <p className="text-muted-foreground">
          A granted plan starts now and replaces the current one{current.renewal && ', and the paid renewal that waits'}.
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button
          variant="outline"
          className="h-11"
          disabled={!planId || reason.trim().length < 5 || (daysValue !== null && (daysValue < 1 || daysValue > 400)) || grant.isPending}
          onClick={() => grant.mutate()}
        >
          Grant plan
        </Button>
        {current && (
          <Confirm
            title="End this profile's plan now?"
            action="End plan"
            destructive
            onConfirm={() => revoke.mutate()}
            trigger={
              <Button variant="destructive" className="h-11" disabled={reason.trim().length < 5 || revoke.isPending}>
                End plan now
              </Button>
            }
          >
            <p>For example a disputed payment or a suspension. The remaining time is lost, with any renewal that waits, and the member loses contact details at once.</p>
          </Confirm>
        )}
      </div>
      <FeatureProfile profileId={profileId} />
    </div>
  );
}

/** Featured (owner, 2 Dec 2026): the owner shows a profile in Discover's Featured carousel for 7 days, free. */
export function FeatureProfile({ profileId }: { profileId: string }) {
  const feature = useMutation({
    mutationFn: () => post(`/owner/profiles/${profileId}/feature`, {}),
    onSuccess: async () => {
      toast.success('Featured for 7 days.');
      await queryClient.invalidateQueries({ queryKey: ['owner', 'promotions'] });
    },
  });
  return (
    <div className="flex flex-col gap-2 border-t pt-4">
      <p>Featured: shown at the top of Discover for 7 days, free. End it early under Plans and prices.</p>
      {feature.isError && <Notice tone="error">{errorMessage(feature.error)}</Notice>}
      <Button variant="outline" className="h-11 self-start" disabled={feature.isPending} onClick={() => feature.mutate()}>
        Feature for 7 days
      </Button>
    </div>
  );
}
