import { CircleSlash, Clock, HeartHandshake, IdCard, ScanFace, UserRoundCheck, type LucideIcon } from 'lucide-react';
import type { BadgeKey, BadgeState, Badges, ProfileView } from '@fh/shared';
import { useI18n } from '@/lib/i18n';

/**
 * The badges (owner, 2 Dec 2026), each meaning one thing: Manager verified, Candidate consent verified (the candidate
 * accepted and checked their phone), Candidate identity verified and Candidate selfie verified (the candidate's phone,
 * identity document and a selfie holding it; the selfie is only ever sent with the document). The wording never says
 * "government verified". Drawn as the demo's .m-earned-badges chips; with none earned, the demo's grey "pending" chip.
 * Order and icons (owner's review notes, 7 Dec 2026): manager, consent, identity, selfie, each with its own icon.
 */
const BADGES: { key: BadgeKey; Icon: LucideIcon }[] = [
  { key: 'managerVerified', Icon: UserRoundCheck },
  { key: 'candidateConsentVerified', Icon: HeartHandshake },
  { key: 'candidateIdentityVerified', Icon: IdCard },
  { key: 'candidateVerified', Icon: ScanFace },
];

/** `explain`: each badge's meaning under the chips (own profile and member pages). */
export function TrustBadges({ badges, explain = false }: { badges: Badges; explain?: boolean; compact?: boolean }) {
  const { t } = useI18n();
  const earned = BADGES.filter((badge) => badges[badge.key]);
  return (
    <>
      <div className="m-earned-badges" role="list" aria-label={t('badges.list')}>
        {earned.map(({ key, Icon }) => (
          <span key={key} role="listitem">
            <Icon size={15} aria-hidden="true" />
            {t(`badges.${key}`)}
          </span>
        ))}
        {!earned.length && (
          <span role="listitem" className="m-checks-pending">
            <Clock size={14} aria-hidden="true" />
            {t('badges.none')}
          </span>
        )}
      </div>
      {explain && earned.length > 0 && (
        <dl className="grid gap-1 text-sm">
          {earned.map(({ key }) => (
            <div key={key}>
              <dt className="sr-only">{t(`badges.${key}`)}</dt>
              <dd className="text-muted-foreground">{t(`badges.${key}.explains`)}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

/**
 * For others: what is not verified, said plainly as tags (owner, 2 Dec 2026), e.g. "Candidate selfie not verified".
 * The manager's badge applies only to a managed profile.
 */
export function UnverifiedTags({ badges, management }: { badges: Badges; management: ProfileView['management'] }) {
  const { t } = useI18n();
  const missing = BADGES.filter(({ key }) => !badges[key] && (key !== 'managerVerified' || management === 'manager'));
  if (!missing.length) return null;
  return (
    <>
      {missing.map(({ key }) => (
        <span key={key} className="m-tag m-tag-unverified">
          <CircleSlash size={13} aria-hidden="true" />
          {t(`badges.${key}.missing`)}
        </span>
      ))}
    </>
  );
}

/**
 * For the profile's own people (owner, 2 Dec 2026): every badge that applies, with where it stands. A full icon when
 * earned, a half-coloured one while it waits (sent, under review or waiting for the candidate), a grey one when nothing
 * has been sent yet.
 */
export function BadgeStatus({ states }: { states: Record<BadgeKey, BadgeState> }) {
  const { t } = useI18n();
  const shown = BADGES.filter(({ key }) => states[key] !== 'not_applicable');
  return (
    <ul className="m-badge-status" aria-label={t('badges.status.title')}>
      {shown.map(({ key, Icon }) => {
        const state = states[key];
        return (
          <li key={key} className={`is-${state.replace('_', '-')}`}>
            <span className="m-badge-icon" aria-hidden="true">
              <Icon size={30} strokeWidth={1.75} className="m-badge-icon-base" />
              {state !== 'not_submitted' && <Icon size={30} strokeWidth={1.75} className="m-badge-icon-fill" />}
            </span>
            <div>
              <strong>{t(`badges.${key}`)}</strong>
              <p>{t(`badges.${key}.explains`)}</p>
            </div>
            <span className="m-badge-state">
              {t(
                state === 'earned'
                  ? 'badges.status.earned'
                  : state === 'pending'
                    ? key === 'candidateConsentVerified'
                      ? 'badges.status.waitingCandidate'
                      : 'badges.status.pending'
                    : 'badges.status.notSubmitted',
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
