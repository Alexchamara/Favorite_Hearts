/**
 * The Boost card on Membership (owner, 2 Dec 2026): a Boost lifts the profile above standard profiles in Discover,
 * with a "Boosted" badge, for the hours the owner set. It is paid like a plan: a bank transfer with the reference, the
 * receipt uploaded here, and the owner's check against the statement. The menu's "Boost profile" opens it (#boost).
 */
import { useEffect, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Rocket } from 'lucide-react';
import { useLocation } from 'react-router';
import { toast } from 'sonner';
import type { BillingOverview, PaymentView, ProfileView } from '@fh/shared';
import { CheckboxField } from '@/components/form/fields';
import { Notice } from '@/components/layout';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { errorMessage, post } from '@/lib/api';
import { formatMoney, formatWhen } from '@/lib/format';
import { say, useI18n } from '@/lib/i18n';
import { refreshBilling } from '@/lib/queries';
import { ChannelChoice, OpenPayment, RefundTermsBox } from './PlanPanel';
import { ResidenceQuestion, ResidenceSummary, shownCurrency } from './Residence';
import type { PaymentChannel } from './labels';

export function BoostCard({ profile, overview }: { profile: ProfileView; overview: BillingOverview }) {
  const { t } = useI18n();
  const { hash } = useLocation();
  const [open, setOpen] = useState(false);
  const { boost } = overview;
  const currency = shownCurrency(overview, profile);
  const again = overview.history.find((payment) => payment.product === 'boost' && payment.canResubmit);
  const price = boost.prices.find((p) => p.currency === currency) ?? null;
  const running = boost.promotions[0] ?? null;
  const waiting = boost.promotions[1] ?? (running && new Date(running.startsAt) > new Date() ? running : null);

  // Opened from the menu's "Boost profile": bring the card into view once it is drawn.
  useEffect(() => {
    if (hash === '#boost') document.getElementById('boost')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [hash]);

  const hours = price?.durationHours ?? boost.prices[0]?.durationHours ?? 168;
  return (
    <section className="m-surface m-boost-card" id="boost" aria-labelledby="boost-title">
      {/* Stacked as the plan cards above it (owner's review notes, 7 Dec 2026): kicker, name, what it is, the price,
          the term, then the action. On its own deep purple with a gold rocket, so it is not taken for another plan
          (owner's revision notes, 24 Dec 2026). */}
      <div className="m-boost-head">
        <span className="m-boost-icon" aria-hidden="true">
          <Rocket size={26} />
        </span>
        <div>
          <span className="m-kicker uppercase">{t('boost.kicker')}</span>
          <h2 id="boost-title">{t('boost.title')}</h2>
        </div>
      </div>
      <p>{t('boost.body', { duration: t('boost.hours', { count: hours }) })}</p>
      {price && (
        <>
          <div className="m-price">
            <small>{price.currency}</small>
            {formatMoney(price.amountMinor, price.currency).replace(price.currency, '').trim()}
          </div>
          <small className="m-boost-term">{t('membership.afterApproval', { term: t('boost.hours', { count: hours }) })}</small>
        </>
      )}
      {running && new Date(running.startsAt) <= new Date() && (
        <Notice title={t('boost.running.title')}>{t('boost.running.body', { date: formatWhen(running.endsAt) })}</Notice>
      )}
      {waiting && waiting !== running && <p className="text-sm">{t('boost.next', { date: formatWhen(waiting.startsAt) })}</p>}
      {boost.blocked && boost.blocked !== 'already_boosted' && <p className="m-small-print">{t(`boost.blocked.${boost.blocked}`)}</p>}
      {!price && <p className="m-small-print">{t('boost.noPrice', { currency })}</p>}
      {boost.openPayment ? (
        <OpenPayment payment={boost.openPayment} anchor="open-boost-payment" />
      ) : (
        <>
          {again && <OpenPayment payment={again} anchor="open-boost-payment" />}
          <Button className="mt-2 h-11 self-start" disabled={Boolean(boost.blocked) || !price} onClick={() => setOpen(true)}>
            <Rocket aria-hidden="true" />
            {t('boost.buy')}
          </Button>
        </>
      )}
      <ProductCheckout
        open={open}
        onClose={() => setOpen(false)}
        overview={overview}
        profile={profile}
        path="boosts"
        prices={boost.prices}
        title={t('boost.checkout.title')}
        body={t('boost.checkout.body')}
        anchor="boost"
      />
    </section>
  );
}

/** A Boost's or the ownership fee's checkout: where you live (asked once; it decides the currency), how you pay, and the refund terms. */
export function ProductCheckout({
  open,
  onClose,
  overview,
  profile,
  path,
  prices,
  title,
  body,
  anchor,
}: {
  open: boolean;
  onClose: () => void;
  overview: BillingOverview;
  profile: ProfileView;
  path: 'boosts' | 'ownership-payments';
  prices: { currency: string; amountMinor: number; durationHours?: number }[];
  title: string;
  body: string;
  anchor: string;
}) {
  const { t, rich } = useI18n();
  const [channel, setChannel] = useState<PaymentChannel | ''>('');
  const [termsRead, setTermsRead] = useState(false);
  const start = useMutation({
    mutationFn: () => post<PaymentView>(`/profiles/${profile.id}/${path}`, { channel, confirmRefundTerms: true }),
    onSuccess: async () => {
      await refreshBilling();
      toast.success(say('checkout.ready'));
      close();
      document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth' });
    },
  });
  function close() {
    onClose();
    setChannel('');
    setTermsRead(false);
    start.reset();
  }
  const { residence } = overview;
  const currency = shownCurrency(overview, profile);
  const price = prices.find((p) => p.currency === currency) ?? null;
  const methods = overview.channels.filter((c) => c.currency === currency);
  const ready = Boolean(price && channel && termsRead && residence && residence.status !== 'change_requested');
  function submit(event: FormEvent) {
    event.preventDefault();
    if (ready) start.mutate();
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <span className="m-kicker uppercase">{t('checkout.kicker')}</span>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{body}</DialogDescription>
          </DialogHeader>
          <div className="m-payment-steps">
            {(['1', '2', '3'] as const).map((n) => (
              <span key={n}>
                <b>{n}</b>
                {t(`checkout.step.${n}`)}
              </span>
            ))}
          </div>
          {start.isError && <Notice tone="error">{errorMessage(start.error)}</Notice>}
          {!residence ? (
            <ResidenceQuestion />
          ) : (
            <>
              <ResidenceSummary residence={residence} />
              {price ? (
                <p className="text-sm">
                  {price.durationHours
                    ? rich(
                        'boost.checkout.price',
                        { strong: (words) => <strong>{words}</strong> },
                        { price: formatMoney(price.amountMinor, price.currency), duration: t('boost.hours', { count: price.durationHours }) },
                      )
                    : rich('ownership.price', { strong: (words) => <strong>{words}</strong> }, { price: formatMoney(price.amountMinor, price.currency) })}
                </p>
              ) : (
                <Notice>{t(path === 'boosts' ? 'boost.noPrice' : 'ownership.noPrice', { currency })}</Notice>
              )}
              <ChannelChoice methods={methods} currency={currency} channel={channel} onChange={setChannel} />
              <RefundTermsBox />
              <CheckboxField checked={termsRead} onChange={setTermsRead} label={t('checkout.termsRead')} />
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {t('common.cancel')}
            </Button>
            {residence && (
              <Button type="submit" disabled={!ready || start.isPending}>
                {start.isPending ? t('checkout.preparing') : t('checkout.submit')}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
