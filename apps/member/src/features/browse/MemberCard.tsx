/** A member as other members see them in lists: cover (blurred unless allowed), name, age, work and place. */
import type { ReactNode } from 'react';
import { BriefcaseBusiness, Crown, Heart, LockKeyhole, MapPin, Rocket, Sparkles, Users } from 'lucide-react';
import { toast } from 'sonner';
import { Link, useLocation, useNavigate } from 'react-router';
import type { MemberCard, PhotoView, SharedContact } from '@fh/shared';
import { TrustBadges } from '@/components/badges';
import { cn } from '@/lib/utils';
import { countriesIn, countryNameIn, managerTag, suggestionLabel, useCountries, useLabels } from '@/features/profile/options';
import { say, useI18n } from '@/lib/i18n';
import { MAX_COMPARE, toggleCompare, useCompare } from '@/features/compare/store';

/** Staff screens only: the place with the country in English. */
export const englishPlaceOf = (card: Pick<MemberCard, 'city' | 'countryCode'>) =>
  [card.city, card.countryCode ? countryNameIn(countriesIn('en'), card.countryCode) : null].filter(Boolean).join(', ');

/** "Kandy, Sri Lanka", with the country in the reader's language. */
export function usePlaceOf() {
  const countries = useCountries();
  return (card: Pick<MemberCard, 'city' | 'countryCode'>) =>
    [card.city, card.countryCode ? countryNameIn(countries, card.countryCode) : null].filter(Boolean).join(', ');
}

/** A photo the server signed for this viewer: the original, or the separate blurred copy (section 7). */
export function PhotoFrame({ photo, name, className, compact = false }: { photo: PhotoView | null; name: string | null; className?: string; compact?: boolean }) {
  const { t } = useI18n();
  if (!photo) {
    return (
      <div className={cn('flex aspect-[3/4] items-center justify-center bg-[var(--ui-soft)] font-serif text-5xl text-muted-foreground', className)} aria-hidden="true">
        {(name ?? '?').slice(0, 1)}
      </div>
    );
  }
  return (
    <div className={cn('relative aspect-[3/4] overflow-hidden bg-[var(--ui-soft)]', className)}>
      <img src={photo.url} alt={t(photo.blurred ? 'member.blurredPhoto' : 'member.photo', { name: name ?? t('member.thisMember') })} className="size-full object-cover" />
      {photo.blurred && !compact && (
        <span className="absolute bottom-2 left-2 rounded-full bg-black/55 px-2.5 py-1 text-xs font-medium text-white">{t('member.blurredBadge')}</span>
      )}
    </div>
  );
}

/**
 * A member in the Discover list, as the demo draws it: a small portrait beside the name, place and work, the badges,
 * and the way into the profile. The whole card is the link.
 */
export function MemberCardLink({ card, href, action }: { card: MemberCard; href: string; action?: ReactNode }) {
  const { t } = useI18n();
  const placeOf = usePlaceOf();
  const place = placeOf(card);
  const link = (
    <Link
      to={href}
      className="group flex h-full flex-col gap-4 rounded-[13px] border bg-card p-4 transition-colors hover:border-[var(--ui-purple)] sm:p-5"
    >
      <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-4">
        <PhotoFrame photo={card.cover} name={card.displayName} className="h-[92px] w-[72px] rounded-[8px] text-3xl" compact />
        <div className="min-w-0">
          <p className="font-serif text-[1.35rem] leading-tight tracking-[-0.02em]">
            {card.displayName ?? t('member.member')}
            {card.age !== null && <span className="text-muted-foreground">, {card.age}</span>}
          </p>
          {place && (
            <p className="mt-1.5 flex items-start gap-1.5 text-[13px] text-muted-foreground">
              <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0">{place}</span>
            </p>
          )}
          {card.occupation && (
            <p className="mt-1 flex items-start gap-1.5 text-[13px] text-muted-foreground">
              <BriefcaseBusiness className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0">{suggestionLabel(t, 'occupation', card.occupation)}</span>
            </p>
          )}
        </div>
      </div>
      <TrustBadges badges={card.badges} compact />
      <span
        className={cn(
          'mt-auto inline-flex min-h-11 items-center justify-center rounded-[10px] border border-[var(--ui-purple)] bg-[var(--ui-purple-soft)] px-4 text-sm font-semibold text-[var(--ui-purple)] transition-colors group-hover:bg-[color-mix(in_srgb,var(--ui-purple)_14%,var(--ui-purple-soft))]',
          action && 'mr-14',
        )}
      >
        {t('browse.view')}
      </span>
    </Link>
  );
  // A control may not sit inside the link (nested interactive elements), so it is laid beside "View profile".
  if (!action) return link;
  return (
    <div className="relative h-full">
      {link}
      <div className="absolute right-4 bottom-4 sm:right-5 sm:bottom-5">{action}</div>
    </div>
  );
}

/**
 * A member in Discover and the shortlist as the demo draws it (.m-card, SCREEN-034/035): the portrait and the name lead
 * into the profile, then place, work, who manages the profile, the earned badges, and "View profile". The bookmark sits
 * beside the name. Owner, 2 Dec 2026: a Featured or Boosted badge in the top-left corner (none for standard cards),
 * "Online" / "Newly joined" / "Recently active", the shared values score and values, "Send interest" (which opens the
 * profile with its sharing confirmation) and "Compare profiles".
 */
export function DiscoverCard({ card, href, action }: { card: MemberCard; href: string; action?: ReactNode }) {
  const { t } = useI18n();
  const picked = useCompare();
  const comparing = picked.includes(card.id);
  const labels = useLabels();
  const placeOf = usePlaceOf();
  const name = card.displayName ?? t('member.member');
  const place = placeOf(card);
  const photo = card.cover;
  const navigate = useNavigate();
  // The list stays behind the profile, which opens as the demo's side sheet (App.tsx).
  const state = { background: useLocation() };
  const sendHref = `${href}${href.includes('?') ? '&' : '?'}send=1`;
  return (
    // Featured and Boosted cards are tinted in their badge's colour; standard cards stay white (owner's review notes,
    // 7 Dec 2026).
    <article className={`m-card is-tier-${card.tier}`} aria-labelledby={`card-${card.id}`}>
      {card.tier !== 'standard' && (
        <span className={`m-tier-badge is-${card.tier}`}>
          {card.tier === 'featured' ? <Crown size={13} aria-hidden="true" /> : <Rocket size={13} aria-hidden="true" />}
          {t(card.tier === 'featured' ? 'card.tier.featured' : 'card.tier.boosted')}
        </span>
      )}
      <div className="m-card-identity">
        <Link className="m-card-photo" to={href} state={state} tabIndex={-1} aria-hidden="true">
          {photo ? (
            <div className="m-portrait" style={{ backgroundImage: `url(${photo.url})`, backgroundSize: 'cover', backgroundPosition: 'center' }} />
          ) : (
            <div className="m-portrait m-photo-private">
              <LockKeyhole size={20} />
            </div>
          )}
        </Link>
        <div className="m-card-identity-copy">
          <div className="m-card-title">
            {/* A button, as in the demo (its styles are for buttons); "View profile" below is the link. */}
            <button type="button" id={`card-${card.id}`} onClick={() => navigate(href, { state })}>
              {name}
              {card.age !== null && <span>, {card.age}</span>}
            </button>
          </div>
          {place && (
            <p className="m-location">
              <MapPin size={14} aria-hidden="true" />
              {place}
            </p>
          )}
          {card.occupation && (
            <p className="m-profession">
              <BriefcaseBusiness size={15} aria-hidden="true" />
              {suggestionLabel(t, 'occupation', card.occupation)}
            </p>
          )}
        </div>
        {action}
      </div>
      {/* Under the photo, on the card's left edge; "Online" with a blinking yellow dot (owner's review notes, 7 Dec 2026). */}
      {card.activity && (
        <div className="m-card-activity">
          <span className={`m-activity is-${card.activity}`}>{t(`card.activity.${card.activity}`)}</span>
        </div>
      )}
      <div className="m-card-body">
        <div className="m-role">
          <Users size={14} aria-hidden="true" />
          {managerTag(t, labels, card.management, card.managerRelationship)}
        </div>
        <TrustBadges badges={card.badges} />
        <p className="m-shared-values">
          <Sparkles size={14} aria-hidden="true" />
          {card.sharedValues === null ? t('card.sharedValues.none') : t('card.sharedValues', { score: card.sharedValues })}
        </p>
        {card.values.length > 0 && (
          <div className="m-values m-card-values" aria-label={t('card.values')}>
            {card.values.map((value) => (
              <span key={value}>{labels.valueLabels[value]}</span>
            ))}
          </div>
        )}
        <div className="m-common">
          <LockKeyhole size={13} aria-hidden="true" />
          {t('card.privateUntilAccepted')}
        </div>
        <div className="m-card-actions">
          <Link className="m-btn m-secondary" to={href} state={state} aria-describedby={`card-${card.id}`}>
            {t('browse.view')}
          </Link>
          <Link className="m-btn" to={sendHref} state={state} aria-describedby={`card-${card.id}`}>
            <Heart size={15} aria-hidden="true" />
            {t('send.button')}
          </Link>
        </div>
        <label className="m-compare-check">
          <input
            type="checkbox"
            checked={comparing}
            onChange={() => {
              if (!toggleCompare(card.id)) toast.error(say('compare.full', { max: MAX_COMPARE }));
            }}
            aria-describedby={`card-${card.id}`}
          />
          {t('compare.pick')}
        </label>
      </div>
    </article>
  );
}

/**
 * A person in the Interests and Connected lists, as the demo's row (.m-person-row): small portrait, name and age (into
 * their profile, which opens as the side sheet over the list), work and place, who manages the profile, and the row's
 * actions. `card` is null when that member is no longer shown (or not to be named), and the row says so.
 */
export function PersonRow({ card, href, actions, children }: { card: MemberCard | null; href?: string; actions?: ReactNode; children?: ReactNode }) {
  const { t } = useI18n();
  const labels = useLabels();
  const placeOf = usePlaceOf();
  const navigate = useNavigate();
  const background = useLocation();
  const open = href ? () => navigate(href, { state: { background } }) : undefined;
  const portrait = card?.cover ? (
    <div className="m-portrait m-small" style={{ backgroundImage: `url(${card.cover.url})`, backgroundSize: 'cover', backgroundPosition: 'center' }} />
  ) : (
    <div className="m-portrait m-photo-private m-small">
      <LockKeyhole size={20} aria-hidden="true" />
    </div>
  );
  return (
    <article className="m-person-row">
      {open ? (
        <button type="button" className="m-avatar-button" tabIndex={-1} aria-hidden="true" onClick={open}>
          {portrait}
        </button>
      ) : (
        portrait
      )}
      <div className="m-row-copy">
        {card ? (
          open ? (
            <button type="button" className="m-name-link" onClick={open}>
              {card.displayName ?? t('member.member')}
              {card.age !== null && `, ${card.age}`}
            </button>
          ) : (
            <strong>
              {card.displayName ?? t('member.member')}
              {card.age !== null && `, ${card.age}`}
            </strong>
          )
        ) : (
          <strong>{t('member.unavailable')}</strong>
        )}
        {card && (
          <p className="m-row-facts">
            {card.occupation && (
              <span>
                <BriefcaseBusiness size={14} aria-hidden="true" />
                {suggestionLabel(t, 'occupation', card.occupation)}
              </span>
            )}
            {placeOf(card) && (
              <span>
                <MapPin size={14} aria-hidden="true" />
                {placeOf(card)}
              </span>
            )}
          </p>
        )}
        {card && (
          <small>
            {managerTag(t, labels, card.management, card.managerRelationship)}
          </small>
        )}
        {children && <div className="m-row-extra">{children}</div>}
      </div>
      {actions && <div className="m-row-actions">{actions}</div>}
    </article>
  );
}

/** Contact details a connection shares (section 4). */
export function ContactList({ contacts }: { contacts: SharedContact[] }) {
  const { t } = useI18n();
  const { contactKindLabels, contactPersonLabels, platformLabels } = useLabels();
  if (!contacts.length) return <p className="mt-2 text-sm text-muted-foreground">{t('member.noContacts')}</p>;
  return (
    <ul className="mt-3 divide-y text-sm">
      {contacts.map((contact) => (
        <li key={`${contact.person}-${contact.kind}-${contact.value}`} className="py-2.5">
          <p className="text-xs font-semibold text-muted-foreground uppercase">
            {contactPersonLabels[contact.person]} · {contact.kind === 'social' && contact.platform ? platformLabels[contact.platform] : contactKindLabels[contact.kind]}
          </p>
          <p className="break-all">{contact.value}</p>
          {contact.notVerifiedByCandidate && <p className="text-xs text-muted-foreground">{t('member.notVerifiedByCandidate')}</p>}
        </li>
      ))}
    </ul>
  );
}
