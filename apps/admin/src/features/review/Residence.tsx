/**
 * Where a payer lives (pricing v1.1; owner, 25 Dec 2026): it decides LKR or USD. The owner confirms it at the first
 * payment review, before approving, and decides every later change here or on the member's page. Only the result, who
 * confirmed it, when and a short note are kept.
 */
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { OwnerPaymentItem, OwnerResidenceView } from '@fh/shared';
import { SelectField, TextField } from '@/components/form/fields';
import { Button } from '@/components/ui/button';
import { ENGLISH_BILLING } from '@/features/billing/labels';
import { countriesIn } from '@/features/profile/options';
import { formatWhen } from '@/lib/format';
import { ReasonAction } from '@admin/components/reason-action';
import { Card, Notice } from '@admin/components/shell';
import { errorMessage, post } from '@admin/lib/api';
import { useResidenceRequests } from '@admin/lib/queries';
import { queryClient } from '@admin/lib/query-client';

const { countryName } = ENGLISH_BILLING;
const COUNTRIES = countriesIn('en').map((c) => ({ value: c.code, label: c.name }));
const paysIn = (country: string) => (country === 'LK' ? 'LKR' : 'USD');

/** The payer's country pays in the other currency: a rejected payment cannot be sent again, only a new one started. */
export const wrongCurrency = ({ residence, currency }: OwnerPaymentItem) => Boolean(residence?.country && paysIn(residence.country) !== currency);

/** Why a payment that waits cannot be approved yet, or null (the server refuses it too). */
export function residenceProblem(item: OwnerPaymentItem): string | null {
  const { residence, currency } = item;
  if (!residence) return 'The payer’s account was deleted, so where they live cannot be confirmed. Refund the money if you received it, or reject this payment.';
  if (residence.status === 'change_requested') return 'The payer asked to change their country. Decide on that first.';
  if (residence.status !== 'confirmed' || !residence.country) return 'Confirm where the payer lives first.';
  if (wrongCurrency(item))
    return `${countryName(residence.country)} pays in ${paysIn(residence.country)}, but this payment is in ${currency}. Reject it so the member can start a new one, or refund the money if you received it.`;
  return null;
}

const refresh = () => Promise.all([['owner'], ['members'], ['overview']].map((queryKey) => queryClient.invalidateQueries({ queryKey })));

type ReviewProps = { userId: string; residence: OwnerResidenceView };

/** Starts afresh whenever the stored answer changes, so the form never keeps a country that was just declined. */
export const ResidenceReview = (props: ReviewProps) => (
  <Review key={[props.residence.status, props.residence.country, props.residence.requestedCountry].join()} {...props} />
);

function Review({ userId, residence }: ReviewProps) {
  const waiting = residence.status === 'change_requested';
  const suggested = residence.requestedCountry ?? residence.country ?? '';
  const [editing, setEditing] = useState(false);
  const [country, setCountry] = useState(suggested);
  const [note, setNote] = useState('');
  const path = `/owner/members/${encodeURIComponent(userId)}/residence`;
  const confirm = useMutation({
    mutationFn: () => post<OwnerResidenceView>(path, { country, ...(note.trim() ? { note } : {}) }),
    onSuccess: async (saved) => {
      toast.success(`Confirmed: ${countryName(saved.country)}, pays in ${paysIn(saved.country!)}.`);
      setEditing(false);
      setNote('');
      await refresh();
    },
  });
  const form = editing || residence.status !== 'confirmed';
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>
        {residence.country ? (
          <>
            <strong>{countryName(residence.country)}</strong>, pays in {paysIn(residence.country)}.{' '}
            {residence.confirmedAt
              ? `Confirmed ${formatWhen(residence.confirmedAt)}${residence.confirmedBy ? ` by ${residence.confirmedBy}` : ''}.`
              : 'Declared by the member, not confirmed yet.'}
          </>
        ) : (
          'The member has not been asked yet.'
        )}
        {residence.note && ` Note: ${residence.note}`}
      </p>
      {waiting && (
        <Notice tone="warning" title={`Asked to change to ${countryName(residence.requestedCountry)}`}>
          <p>
            On {formatWhen(residence.requestedAt!)}: “{residence.requestReason}”
          </p>
        </Notice>
      )}
      {!waiting && residence.declineReason && <p>Last change declined: {residence.declineReason}</p>}
      {confirm.isError && <Notice tone="error">{errorMessage(confirm.error)}</Notice>}
      {form ? (
        <>
          <p className="text-muted-foreground">
            Compare the source of the transfer, the verified phone number and the identity document already on file. Do not ask for more
            documents, and do not copy any numbers into the note.
          </p>
          <SelectField label="Lives in" value={country} onChange={setCountry} options={COUNTRIES} />
          <TextField label="Note (optional)" hint="What you compared, in a few words." value={note} onChange={setNote} maxLength={300} />
          <div className="flex flex-wrap gap-3">
            <Button className="h-11" disabled={!country || confirm.isPending} onClick={() => confirm.mutate()}>
              {country ? `Confirm ${countryName(country)} (${paysIn(country)})` : 'Confirm'}
            </Button>
            {waiting && (
              <ReasonAction
                label="Decline the change"
                title="Decline this change?"
                explain={`The member stays in ${countryName(residence.country)} and pays in ${paysIn(residence.country!)}. They see your reason and get an email.`}
                reasonLabel="Reason (the member sees it)"
                run={(reason) => post(`${path}/decline`, { reason })}
                done={async () => {
                  toast.success('Declined. The member sees your reason.');
                  await refresh();
                }}
              />
            )}
            {editing && (
              <Button variant="outline" className="h-11" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            )}
          </div>
        </>
      ) : (
        <button type="button" className="m-text self-start" onClick={() => setEditing(true)}>
          Correct the country
        </button>
      )}
    </div>
  );
}

/** Changes members asked for, above the payments. Nothing is drawn while none waits. */
export function ResidenceRequests() {
  const requests = useResidenceRequests();
  if (requests.isError) return <Notice tone="error">{errorMessage(requests.error)}</Notice>;
  if (!requests.data?.length) return null;
  return (
    <div className="mb-6 flex flex-col gap-4">
      <h3>Country changes to decide</h3>
      {requests.data.map((item) => (
        <Card key={item.userId}>
          <h4 className="mb-2 font-semibold">{item.name ?? 'Unnamed account'}</h4>
          <ResidenceReview userId={item.userId} residence={item.residence} />
        </Card>
      ))}
    </div>
  );
}
