/**
 * The Boost card on Membership (owner, 2 Dec 2026; pricing v1.1): a Boost gives the profile a turn in the "Boosted"
 * places at the top of Discover. One runs and one may wait. The member starts the Boosts their plan includes here; another
 * is paid like a plan: a bank transfer with the reference, the receipt uploaded here, and the owner's check against the
 * statement. The menu's "Boost profile" opens it (#boost).
 */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Rocket } from 'lucide-react';
import { useLocation } from 'react-router';
import { toast } from 'sonner';
import { INCLUDED_BOOST_HOURS, type BillingOverview, type IncludedBoosts, type PaymentView, type ProfileView, type PromotionView } from '@fh/shared';
import { Confirm } from '@/components/confirm';
import { CheckboxField } from '@/components/form/fields';
import { Notice } from '@/components/layout';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { errorMessage, post } from '@/lib/api';
import { formatMoney, formatWhen } from '@/lib/format';
import { say, useI18n, type Translate } from '@/lib/i18n';
import { refreshBilling } from '@/lib/queries';
import { ChannelChoice, OpenPayment, RefundTermsBox } from './PlanPanel';
import { ResidenceQuestion, ResidenceSummary, shownCurrency } from './Residence';
import type { PaymentChannel } from './labels';

/** "7 days (168 hours)"; hours alone when they are not whole days. */
const boostLength = (t: Translate, hours: number) => (hours % 24 === 0 ? t('boost.days', { count: hours / 24, hours }) : t('boost.hours', { count: hours }));

export function BoostCard({ profile, overview }: { profile: ProfileView; overview: BillingOverview }) {
  const { t } = useI18n();
  const { hash } = useLocation();
  const [open, setOpen] = useState(false);
  const { boost } = overview;
  const currency = shownCurrency(overview, profile);
  const again = overview.history.find((payment) => payment.product === 'boost' && payment.canResubmit);
  const price = boost.prices.find((p) => p.currency === currency) ?? null;
  const [running, waiting] = boost.promotions;
  const offSale = boost.blocked === 'sales_off';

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
      <p>{t('boost.body', { duration: boostLength(t, hours) })}</p>
      {!overview.current && <p>{t('boost.noPlan')}</p>}
      {running && (
        <Notice title={t('boost.running.title')}>
          {t('boost.running.body', { date: formatWhen(running.endsAt) })} {running.source === 'included' && t('boost.fromPlan')}
          {waiting && (
            <span className="mt-1 block">
              {t('boost.next', { date: formatWhen(waiting.startsAt) })} {waiting.source === 'included' && t('boost.fromPlan')}
            </span>
          )}
        </Notice>
      )}
      {boost.included && <IncludedInPlan profileId={profile.id} included={boost.included} waits={Boolean(running)} />}
      {price && !offSale && (
        <>
          <div className="m-price">
            <small>{price.currency}</small>
            {formatMoney(price.amountMinor, price.currency).replace(price.currency, '').trim()}
          </div>
          <small className="m-boost-term">{t('membership.afterApproval', { term: boostLength(t, hours) })}</small>
        </>
      )}
      {boost.blocked && !boost.openPayment && <p className="m-small-print">{t(`boost.blocked.${boost.blocked}`)}</p>}
      {!price && !offSale && <p className="m-small-print">{t('boost.noPrice', { currency })}</p>}
      {boost.openPayment ? (
        <OpenPayment payment={boost.openPayment} anchor="open-boost-payment" />
      ) : (
        <>
          {again && <OpenPayment payment={again} anchor="open-boost-payment" />}
          {!offSale && (
            <Button className="mt-2 h-11 self-start" disabled={Boolean(boost.blocked) || !price} onClick={() => setOpen(true)}>
              <Rocket aria-hidden="true" />
              {t('boost.buy')}
            </Button>
          )}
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
      >
        <Notice>
          <ul className="flex list-disc flex-col gap-1 pl-4">
            {!overview.current && (
              <li>
                <strong>{t('boost.noPlan')}</strong>
              </li>
            )}
            <li>{running ? t('boost.checkout.startsAfter', { date: formatWhen(lastEnd(boost.promotions)) }) : t('boost.checkout.startsNow')}</li>
            <li>{t('boost.rule.clock')}</li>
            <li>{t('boost.rule.ends')}</li>
          </ul>
        </Notice>
      </ProductCheckout>
    </section>
  );
}

const lastEnd = (promotions: PromotionView[]) => promotions[promotions.length - 1]!.endsAt;

/** The Boosts of the plan term in force: how many are left, until when, and starting one after its rules are read. */
function IncludedInPlan({ profileId, included, waits }: { profileId: string; included: IncludedBoosts; waits: boolean }) {
  const { t } = useI18n();
  const start = useMutation({
    mutationFn: () => post<PromotionView>(`/profiles/${profileId}/boosts/included`, { left: included.left }),
    onSuccess: async (started) => {
      await refreshBilling();
      toast.success(say(new Date(started.startsAt) > new Date() ? 'boost.included.waits' : 'boost.included.started'));
    },
    onError: async (error) => {
      toast.error(errorMessage(error));
      await refreshBilling();
    },
  });
  const starts = waits ? new Date(included.startsAt) : new Date();
  const ends = new Date(starts.getTime() + INCLUDED_BOOST_HOURS * 3_600_000).toISOString();
  return (
    <div className="m-boost-included" aria-labelledby="boost-included">
      <h3 id="boost-included">{t('boost.included.title')}</h3>
      <p>
        {included.left === 0
          ? t('boost.included.used', { total: included.total })
          : t('boost.included.left', { left: included.left, total: included.total, duration: boostLength(t, INCLUDED_BOOST_HOURS), date: formatWhen(included.useBy) })}
      </p>
      {included.blocked === 'after_plan' && <p>{t('boost.blocked.after_plan')}</p>}
      {included.left > 0 && (
        <Confirm
          title={t('boost.included.confirm.title')}
          action={t('boost.included.start')}
          onConfirm={() => start.mutate()}
          trigger={
            <Button className="h-11 self-start" disabled={Boolean(included.blocked) || start.isPending}>
              <Rocket aria-hidden="true" />
              {t('boost.included.start')}
            </Button>
          }
        >
          <p>
            {waits
              ? t('boost.included.confirm.later', { start: formatWhen(included.startsAt), date: formatWhen(ends) })
              : t('boost.included.confirm.now', { date: formatWhen(ends) })}
          </p>
          <p>{t('boost.rule.clock')}</p>
          <p>{t('boost.rule.ends')}</p>
          <p>{t('boost.included.confirm.final')}</p>
        </Confirm>
      )}
    </div>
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
  children,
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
  /** What to know before paying, above the refund terms. */
  children?: ReactNode;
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
                        { price: formatMoney(price.amountMinor, price.currency), duration: boostLength(t, price.durationHours) },
                      )
                    : rich('ownership.price', { strong: (words) => <strong>{words}</strong> }, { price: formatMoney(price.amountMinor, price.currency) })}
                </p>
              ) : (
                <Notice>{t(path === 'boosts' ? 'boost.noPrice' : 'ownership.noPrice', { currency })}</Notice>
              )}
              {children}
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
