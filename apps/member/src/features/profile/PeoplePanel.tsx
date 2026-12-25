/**
 * Guardian-managed profiles (OWNER-DECISIONS section 5). The manager invites the candidate (from Trust & access since
 * 2 Dec 2026); the candidate confirms, switches the manager's photo uploads, withdraws consent, or takes the profile over.
 */
import { useMutation } from '@tanstack/react-query';
import { IdCard, Smartphone } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router';
import { toast } from 'sonner';
import type { OwnershipOverview, ProfileView, VerificationCaseView } from '@fh/shared';
import { Card, Notice } from '@/components/layout';
import { Confirm } from '@/components/confirm';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { errorMessage, patch, post } from '@/lib/api';
import { keys, refreshBilling, storeProfile, useBilling, useMe, useMyCases, useRules } from '@/lib/queries';
import { queryClient } from '@/lib/query-client';
import { formatWhen as when } from '@/lib/format';
import { say, useI18n } from '@/lib/i18n';
import { useLabels } from './options';

export function PeoplePanel({ profile }: { profile: ProfileView }) {
  const { t } = useI18n();
  if (profile.me.role === 'manager') return <ManagerSide profile={profile} />;
  if (profile.management === 'manager') return <CandidateSide profile={profile} />;
  return (
    <Card>
      <p>{t('people.selfManaged')}</p>
    </Card>
  );
}

function ManagerSide({ profile }: { profile: ProfileView }) {
  const { candidate, invitation } = profile;
  const { t, rich } = useI18n();
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <h2 className="font-serif text-2xl">{t('people.candidate.title')}</h2>
        {candidate.joined ? (
          <>
            <p className="mt-2 text-sm">
              {candidate.confirmedAt
                ? t('people.candidate.joinedOn', {
                    name: profile.fields.displayName ?? t('deleteProfile.theCandidate'),
                    date: when(candidate.confirmedAt),
                  })
                : t('people.candidate.joined', { name: profile.fields.displayName ?? t('deleteProfile.theCandidate') })}
            </p>
            {profile.manager && (
              <ul className="mt-4 flex flex-col gap-1 text-sm">
                <li>{t('people.perm.always')}</li>
                <li>{t(profile.manager.canUploadPhotos ? 'people.perm.photos.yes' : 'people.perm.photos.no')}</li>
              </ul>
            )}
          </>
        ) : candidate.objectedAt ? (
          <Notice tone="warning" title={t('people.declined.title')}>
            {t('people.declined.body')}
          </Notice>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">{t('people.inviteIntro')}</p>
        )}
        {invitation && !candidate.joined && (
          <p className="mt-4 text-sm">
            {rich(
              invitation.state === 'waiting'
                ? 'people.invitation.waiting'
                : invitation.state === 'expired'
                  ? 'people.invitation.expired'
                  : invitation.state === 'replaced'
                    ? 'people.invitation.replaced'
                    : 'people.invitation.used',
              { strong: (words) => <strong>{words}</strong> },
              { contact: invitation.contact, date: when(invitation.expiresAt) },
            )}
          </p>
        )}
      </Card>
      {!candidate.joined && !candidate.objectedAt && (
        <Card>
          <h2 className="font-serif text-2xl">{t(profile.invitation ? 'inviteForm.newTitle' : 'inviteForm.title')}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{t('candidateInvite.fromTrust')}</p>
          <Button asChild variant="outline" className="mt-4 h-11">
            <Link to="/verify#invite">{t('candidateInvite.open')}</Link>
          </Button>
        </Card>
      )}
      {candidate.joined && <HandOverCard profile={profile} />}
    </div>
  );
}

/** A manager steps away from a profile whose candidate joined: the candidate runs it alone, as after a takeover. */
function HandOverCard({ profile }: { profile: ProfileView }) {
  const navigate = useNavigate();
  const { t } = useI18n();
  const name = profile.fields.displayName ?? t('account.dialog.theCandidate');
  const Name = profile.fields.displayName ?? t('deleteProfile.theCandidate');
  const handOver = useMutation({
    mutationFn: () => post<void>(`/profiles/${profile.id}/hand-over`),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: keys.profile(profile.id) });
      await queryClient.invalidateQueries({ queryKey: keys.profiles });
      navigate('/', { replace: true });
      toast.success(say('handOver.done', { name: Name }));
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  return (
    <Card>
      <h2 className="font-serif text-2xl">{t('handOver.title')}</h2>
      <p className="mt-2 text-sm text-muted-foreground">{t('handOver.body', { name })}</p>
      <Confirm
        trigger={
          <Button variant="outline" className="mt-5 h-11" disabled={handOver.isPending}>
            {t('handOver.button', { name })}
          </Button>
        }
        title={t('handOver.confirm.title', { name })}
        action={t('handOver.confirm.action')}
        onConfirm={() => handOver.mutate()}
      >
        <p>{t('handOver.confirm.access')}</p>
        <p>{t('handOver.confirm.contacts')}</p>
        <p>{t('handOver.confirm.paused', { name })}</p>
        <p>{t('handOver.confirm.told', { name: Name })}</p>
      </Confirm>
    </Card>
  );
}

/** The joined candidate's controls; the photo switch opens once their phone is checked (consent verified). */
export function CandidateSide({ profile }: { profile: ProfileView }) {
  const manager = profile.manager;
  const { t } = useI18n();
  const { relationshipLabels } = useLabels();
  const rules = useRules();
  const inWorkspace = useLocation().pathname.startsWith('/candidate/');
  const billing = useBilling(profile.id);
  const ownership = billing.data?.ownership ?? null;
  const act = useMutation({
    mutationFn: (path: 'take-over' | 'withdraw-consent' | 'ownership-request') => post<ProfileView>(`/profiles/${profile.id}/${path}`),
    onSuccess: async (updated, path) => {
      await storeProfile(updated);
      await refreshBilling();
      toast.success(
        say(
          updated.management === 'self'
            ? 'people.takenOver'
            : path === 'take-over'
              ? 'people.managerRemoved'
              : path === 'withdraw-consent'
                ? 'people.withdrawn'
                : 'people.ownershipAsked',
        ),
      );
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const permissions = useMutation({
    mutationFn: (canUploadPhotos: boolean) => patch<ProfileView>(`/profiles/${profile.id}/manager`, { canUploadPhotos }),
    onSuccess: storeProfile,
    onError: (error) => toast.error(errorMessage(error)),
  });

  return (
    <div className="flex flex-col gap-6">
      {manager && (
        <Card>
          <h2 className="font-serif text-2xl">
            {t('people.manager.title', { name: manager.name, relationship: relationshipLabels[manager.relationship].toLowerCase() })}
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">{t('people.manager.since', { date: when(manager.since) })}</p>
          <p className="mt-4 text-sm">{t('people.perm.always')}</p>
          {profile.badges.candidateConsentVerified ? (
            <div className="mt-4 flex items-center justify-between gap-4">
              <span className="text-sm" id="perm-photos">
                {t('people.perm.canUploadPhotos')}
              </span>
              <Switch
                checked={manager.canUploadPhotos}
                disabled={permissions.isPending}
                onCheckedChange={(checked) => permissions.mutate(checked)}
                aria-labelledby="perm-photos"
              />
            </div>
          ) : (
            <div className="mt-4">
              <Notice>
                {t('people.perm.verifyFirst')}{' '}
                {!inWorkspace && (
                  <Link className="underline underline-offset-4" to={`/candidate/${profile.id}`}>
                    {t('workspace.open')}
                  </Link>
                )}
              </Notice>
            </div>
          )}
        </Card>
      )}

      {/* The workspace shows it first, above the checks. */}
      {ownership && !inWorkspace && <TakeoverCard profile={profile} ownership={ownership} />}

      <Card>
        <h2 className="font-serif text-2xl">{t('consent.title')}</h2>
        {profile.candidate.objectedAt ? (
          <>
            <p className="mt-2 text-sm">{t('consent.objected', { days: rules.consent_withdrawal_grace_days })}</p>
            {billing.data && !ownership && (
              <Button className="mt-5 h-11" variant="outline" disabled={act.isPending} onClick={() => act.mutate('ownership-request')}>
                {t('ownership.ask')}
              </Button>
            )}
          </>
        ) : (
          <>
            <p className="mt-2 text-sm text-muted-foreground">{t('consent.body')}</p>
            <Confirm
              trigger={
                <Button className="mt-5 h-11" variant="outline" disabled={act.isPending}>
                  {t('consent.withdraw')}
                </Button>
              }
              title={t('consent.confirm.title')}
              action={t('consent.confirm.action')}
              destructive
              onConfirm={() => act.mutate('withdraw-consent')}
            >
              <p>{t('consent.confirm.body')}</p>
              <p>{t('consent.confirm.connections', { days: rules.consent_withdrawal_grace_days })}</p>
              <p>{t('consent.confirm.back')}</p>
            </Confirm>
          </>
        )}
      </Card>

      {manager && (
        <Card>
          <h2 className="font-serif text-2xl">{t('takeOver.title')}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{t('takeOver.body')}</p>
          <Confirm
            trigger={
              <Button className="mt-5 h-11" disabled={act.isPending}>
                {t('takeOver.button')}
              </Button>
            }
            title={t('takeOver.confirm.title')}
            action={t('takeOver.button')}
            onConfirm={() => act.mutate('take-over')}
          >
            <p>{t('takeOver.confirm.access', { name: manager.name })}</p>
            <p>{t('takeOver.confirm.contacts', { name: manager.name })}</p>
            <p>{t(profile.badges.candidateIdentityVerified ? 'takeOver.confirm.ready' : 'takeOver.confirm.paused')}</p>
            <p>{t('takeOver.confirm.free')}</p>
          </Confirm>
        </Card>
      )}
    </div>
  );
}

/**
 * Taking the profile over is free (pricing v1.1): what is left of the candidate's own checks, each with where it stands.
 * Once both are approved the profile passes to them by itself, and the workspace opens the profile page.
 */
export function TakeoverCard({ profile, ownership }: { profile: ProfileView; ownership: OwnershipOverview }) {
  const { t } = useI18n();
  const me = useMe().data;
  const cases = useMyCases().data;
  const inWorkspace = useLocation().pathname.startsWith('/candidate/');
  if (!me || !cases) return null;
  const document = documentState(cases);
  const checks = [
    { key: 'phone', Icon: Smartphone, state: me.phoneNumberVerified ? 'done' : 'todo' },
    { key: 'document', Icon: IdCard, state: document },
  ] as const;
  return (
    <Card>
      <h2 className="font-serif text-2xl">{t('ownership.title')}</h2>
      <p className="mt-2 text-sm text-muted-foreground">{t(ownership.reason === 'manager_removed' ? 'ownership.why.removed' : 'ownership.why.consent')}</p>
      <ul className="m-badge-status mt-4" aria-label={t('ownership.left')}>
        {checks.map(({ key, Icon, state }) => (
          <li key={key} className={state === 'done' ? 'is-earned' : state === 'pending' ? 'is-pending' : 'is-not-submitted'}>
            <span className="m-badge-icon" aria-hidden="true">
              <Icon size={30} strokeWidth={1.75} className="m-badge-icon-base" />
              {(state === 'done' || state === 'pending') && <Icon size={30} strokeWidth={1.75} className="m-badge-icon-fill" />}
            </span>
            <div>
              <strong>{t(`ownership.check.${key}`)}</strong>
            </div>
            <span className="m-badge-state">{t(`ownership.state.${state}`)}</span>
          </li>
        ))}
      </ul>
      <p className="pt-3 text-sm">{t('ownership.next')}</p>
      {!inWorkspace && (
        <Button asChild className="mt-5 h-11">
          <Link to={`/candidate/${profile.id}`}>{t('ownership.open')}</Link>
        </Button>
      )}
    </Card>
  );
}

/** Where the candidate's identity document stands: the check needs an approved one that came with a selfie. */
function documentState(cases: VerificationCaseView[]) {
  if (cases.some((c) => c.status === 'approved' && c.withSelfie)) return 'done';
  if (cases.some((c) => c.status === 'pending')) return 'pending';
  if (cases.some((c) => c.status === 'approved')) return 'selfie';
  return cases.length > 0 ? 'rejected' : 'todo';
}
