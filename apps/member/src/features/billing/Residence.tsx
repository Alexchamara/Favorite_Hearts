/**
 * Where the payer lives (pricing v1.1): it decides LKR or USD. It is declared once, at registration or here before the
 * first payment, and confirmed by us at the first payment review. After that a member can only ask for a change.
 */
import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { toast } from 'sonner';
import type { BillingOverview, ProfileView, ResidenceView } from '@fh/shared';
import { SelectField, TextAreaField } from '@/components/form/fields';
import { Notice } from '@/components/layout';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ApiError, errorMessage, post, put } from '@/lib/api';
import { formatDay } from '@/lib/format';
import { say, useI18n } from '@/lib/i18n';
import { refreshBilling } from '@/lib/queries';
import { useCountries } from '@/features/profile/options';
import { useBillingLabels } from './labels';

export const currencyOf = (country: string) => (country === 'LK' ? 'LKR' : 'USD');

/** The currency prices are shown in: the payer's own, or a guess from the profile until they say where they live. */
export const shownCurrency = (overview: BillingOverview, profile: ProfileView) =>
  currencyOf(overview.residence?.country ?? profile.fields.countryCode ?? 'LK');

/** The question asked once, inside a checkout, when the account has no country yet. */
export function ResidenceQuestion() {
  const { t } = useI18n();
  const countries = useCountries();
  const [country, setCountry] = useState('');
  const save = useMutation({ mutationFn: () => put<ResidenceView>('/residence', { country }), onSuccess: refreshBilling });
  return (
    <div className="flex flex-col gap-4">
      {save.isError && <Notice tone="error">{errorMessage(save.error)}</Notice>}
      <SelectField
        label={t('residence.question')}
        hint={t('residence.hint')}
        value={country}
        onChange={setCountry}
        options={countries.map((c) => ({ value: c.code, label: c.name }))}
      />
      <Button type="button" className="h-11 self-start" disabled={!country || save.isPending} onClick={() => save.mutate()}>
        {save.isPending ? t('common.saving') : t('residence.save')}
      </Button>
    </div>
  );
}

/** Membership's card, and the line in each checkout: the country, whether it is confirmed, and the way to ask for a change. */
export function ResidenceSummary({ residence, card = false }: { residence: ResidenceView; card?: boolean }) {
  const { t, rich } = useI18n();
  const { countryName } = useBillingLabels();
  const [asking, setAsking] = useState(false);
  const waiting = residence.status === 'change_requested';
  const body = (
    <>
      <p className={card ? undefined : 'text-sm'}>
        <MapPin size={16} aria-hidden="true" className="mr-1 inline" />
        {rich('residence.pays', { strong: (words) => <strong>{words}</strong> }, { country: countryName(residence.country), currency: currencyOf(residence.country) })}{' '}
        {!waiting && t(residence.status === 'confirmed' ? 'residence.confirmed' : 'residence.declared')}
      </p>
      {waiting && (
        <Notice tone="warning" title={t('residence.waiting.title')}>
          {t('residence.waiting.body', { country: countryName(residence.requestedCountry), date: formatDay(residence.requestedAt!) })}
        </Notice>
      )}
      {residence.declineReason && <Notice title={t('residence.declined.title')}>{t('plan.rejected.reason', { reason: residence.declineReason })}</Notice>}
      {!waiting && (
        <button type="button" className="m-text self-start underline underline-offset-4" onClick={() => setAsking(true)}>
          {t('residence.change')}
        </button>
      )}
      <ChangeDialog open={asking} residence={residence} onClose={() => setAsking(false)} />
    </>
  );
  if (!card) return <div className="flex flex-col gap-2">{body}</div>;
  return (
    <section className="m-surface mb-4 flex flex-col gap-2" aria-labelledby="residence-title">
      <h3 id="residence-title">{t('residence.title')}</h3>
      {body}
    </section>
  );
}

function ChangeDialog({ open, residence, onClose }: { open: boolean; residence: ResidenceView; onClose: () => void }) {
  const { t } = useI18n();
  const countries = useCountries();
  const [country, setCountry] = useState('');
  const [reason, setReason] = useState('');
  const ask = useMutation({
    mutationFn: () => post<ResidenceView>('/residence/change', { country, reason }),
    onSuccess: async () => {
      await refreshBilling();
      toast.success(say('residence.asked'));
      close();
    },
  });
  function close() {
    onClose();
    setCountry('');
    setReason('');
    ask.reset();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    // Opened from a checkout, this form sits inside that one for React: its submit must not start the payment.
    event.stopPropagation();
    ask.mutate();
  }
  const fields = ask.error instanceof ApiError ? ask.error.fields : undefined;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t('residence.change.title')}</DialogTitle>
            <DialogDescription>{t('residence.change.body')}</DialogDescription>
          </DialogHeader>
          {ask.isError && <Notice tone="error">{errorMessage(ask.error)}</Notice>}
          <SelectField
            label={t('residence.change.country')}
            value={country}
            onChange={setCountry}
            error={fields?.country}
            options={countries.filter((c) => c.code !== residence.country).map((c) => ({ value: c.code, label: c.name }))}
          />
          <TextAreaField label={t('residence.change.reason')} hint={t('residence.change.reasonHint')} rows={3} maxLength={500} value={reason} onChange={setReason} error={fields?.reason} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!country || reason.trim().length < 5 || ask.isPending}>
              {t('residence.change.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
