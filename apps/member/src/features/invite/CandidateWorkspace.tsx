/**
 * The candidate's verification workspace (owner, 2 Dec 2026), where the invitation leads once accepted: the
 * candidate's own phone check (Candidate consent verified), then a selfie with their identity document (Candidate
 * verified and Candidate identity verified, once staff approve), then what the manager may do, consent and taking over.
 * While they take the profile over, what is left to do comes first; once their checks are approved the profile is theirs
 * and this page leads to it.
 */
import { Navigate, useParams } from 'react-router';
import { BadgeStatus } from '@/components/badges';
import { AppShell, Loading, Notice } from '@/components/layout';
import { errorMessage } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { useBilling, useProfile } from '@/lib/queries';
import { CandidateSide, TakeoverCard } from '@/features/profile/PeoplePanel';
import { useLabels } from '@/features/profile/options';
import { DocumentCheck, PhoneCheck } from '@/features/trust/VerifyPage';

export default function CandidateWorkspace() {
  const { id = '' } = useParams();
  const profile = useProfile(id);
  const ownership = useBilling(id).data?.ownership;
  const { t } = useI18n();
  const { relationshipLabels } = useLabels();
  if (profile.isPending) {
    return (
      <AppShell width="wide">
        <Loading />
      </AppShell>
    );
  }
  if (profile.isError) {
    return (
      <AppShell width="wide">
        <Notice tone="error">{errorMessage(profile.error)}</Notice>
      </AppShell>
    );
  }
  const view = profile.data;
  // Only the candidate of a managed profile has a workspace; anyone else goes to the profile itself.
  if (view.me.role !== 'candidate' || view.management !== 'manager') return <Navigate to={`/profiles/${view.id}`} replace />;
  const manager = view.manager;
  return (
    <AppShell width="wide">
      <div className="m-page-heading">
        <div>
          <span className="m-kicker uppercase">{t('workspace.kicker')}</span>
          <h1>{t('workspace.title')}</h1>
          <p>
            {manager
              ? t('workspace.intro', { manager: manager.name, relationship: relationshipLabels[manager.relationship].toLowerCase() })
              : t('workspace.introNoManager')}
          </p>
        </div>
      </div>
      {ownership && (
        <div className="mb-6">
          <TakeoverCard profile={view} ownership={ownership} />
        </div>
      )}
      <section className="m-surface m-trust-section" aria-labelledby="workspace-checks">
        <span className="m-kicker uppercase">{t('workspace.checks.kicker')}</span>
        <h2 id="workspace-checks">{t('workspace.checks.title')}</h2>
        <p>{t('workspace.checks.body')}</p>
        <ol className="m-trust-steps">
          <li>
            <PhoneCheck />
          </li>
          <li>
            <DocumentCheck selfieNeeded />
          </li>
        </ol>
        <BadgeStatus states={view.badgeStates} />
      </section>
      <section className="m-trust-section mt-6" aria-label={t('workspace.privileges')}>
        <CandidateSide profile={view} />
      </section>
    </AppShell>
  );
}
