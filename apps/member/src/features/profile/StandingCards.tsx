/**
 * Cards for the profile overview: the plan, its expiry warning and what is left of its request limits (sections 2, 3);
 * and "engaged or married" (section 7), which hides the profile and ends the plan and any Boost after a clear warning. Deleting is
 * one "Delete account" on Privacy & safety (owner, 2 Dec 2026).
 */
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { ProfileView } from '@fh/shared';
import { Confirm } from '@/components/confirm';
import { Card, Notice } from '@/components/layout';
import { Button } from '@/components/ui/button';
import { errorMessage, post } from '@/lib/api';
import { formatDay, formatWhen } from '@/lib/format';
import { refreshRelations, storeProfile, usePlan } from '@/lib/queries';
import { PlanSummary } from '@/features/billing/PlanPanel';
import { say, useI18n } from '@/lib/i18n';

/** `onOpenPlans`: opens the profile's Plan section. */
export function PlanCard({ profile, onOpenPlans }: { profile: ProfileView; onOpenPlans: () => void }) {
  const plan = usePlan(profile.id);
  const { t } = useI18n();
  return (
    <Card>
      <h2 className="font-serif text-2xl">{t('profile.tab.plan')}</h2>
      {plan.isPending ? null : plan.isError ? (
        <div className="mt-3">
          <Notice tone="error">{errorMessage(plan.error)}</Notice>
        </div>
      ) : plan.data.active ? (
        <div className="mt-2">
          <PlanSummary usage={plan.data} />
        </div>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">{t('standing.plan.none')}</p>
      )}
      <Button variant="outline" className="mt-4 h-11" onClick={onOpenPlans}>
        {t(plan.data?.active ? 'standing.plan.manage' : 'standing.plan.see')}
      </Button>
    </Card>
  );
}

export function EngagedCard({ profile }: { profile: ProfileView }) {
  const plan = usePlan(profile.id);
  const { t } = useI18n();
  const mark = useMutation({
    mutationFn: () => post<ProfileView>(`/profiles/${profile.id}/engaged`, { confirmForfeit: true }),
    onSuccess: async (updated) => {
      await storeProfile(updated);
      await refreshRelations();
      toast.success(say('engaged.done'));
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  if (profile.status !== 'published' && profile.status !== 'paused') return null;
  if (!profile.me.canEdit && profile.me.role !== 'candidate') return null;
  return (
    <Card>
      <h2 className="font-serif text-2xl">{t('engaged.title')}</h2>
      <p className="mt-2 text-sm text-muted-foreground">{t('engaged.body')}</p>
      <Confirm
        title={t('engaged.confirm.title')}
        action={t('engaged.confirm.action')}
        destructive
        onConfirm={() => mark.mutate()}
        trigger={
          <Button variant="outline" className="mt-4 h-11" disabled={mark.isPending}>
            {t('engaged.button')}
          </Button>
        }
      >
        <p>{t('engaged.confirm.hidden')}</p>
        {plan.data?.active ? (
          <p>
            <strong>{t('engaged.confirm.planEnds', { date: formatDay(plan.data.endsAt!) })}</strong>
          </p>
        ) : (
          <p>{t('engaged.confirm.noPlan')}</p>
        )}
        {plan.data?.boostEndsAt && (
          <p>
            <strong>{t('engaged.confirm.boostEnds', { date: formatWhen(plan.data.boostEndsAt) })}</strong>
          </p>
        )}
        <p>{t('engaged.confirm.requests')}</p>
      </Confirm>
    </Card>
  );
}
