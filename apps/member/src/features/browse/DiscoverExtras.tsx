/**
 * Discover's additions (owner, 2 Dec 2026): the Featured carousel at the top, and the filters in use as chips that
 * each remove their filter.
 */
import { useRef } from 'react';
import { ChevronLeft, ChevronRight, Crown, X } from 'lucide-react';
import type { MemberCard, ProfileView } from '@fh/shared';
import { formatHeight, suggestionLabel, useLabels } from '@/features/profile/options';
import { useI18n, type AppTextKey } from '@/lib/i18n';
import { withAs } from './acting';
import { DiscoverCard } from './MemberCard';

export function FeaturedCarousel({ cards, acting }: { cards: MemberCard[]; acting: ProfileView | null }) {
  const { t } = useI18n();
  const track = useRef<HTMLDivElement>(null);
  const scroll = (direction: 1 | -1) => track.current?.scrollBy({ left: direction * track.current.clientWidth * 0.8, behavior: 'smooth' });
  return (
    <section className="m-featured" aria-labelledby="featured-title">
      <div className="m-featured-head">
        <h2 id="featured-title">
          <Crown size={18} aria-hidden="true" />
          {t('browse.featured')}
        </h2>
        {cards.length > 1 && (
          <div className="m-featured-nav">
            <button type="button" aria-label={t('browse.featured.previous')} onClick={() => scroll(-1)}>
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            <button type="button" aria-label={t('browse.featured.next')} onClick={() => scroll(1)}>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
      {/* Scrolls sideways; focusable so keyboard users can scroll it too. */}
      <div className="m-featured-track" ref={track} tabIndex={0} role="region" aria-label={t('browse.featured')}>
        {cards.map((card) => (
          <div className="m-featured-item" key={card.id}>
            <DiscoverCard card={card} href={withAs(`/members/${card.id}`, acting)} />
          </div>
        ))}
      </div>
    </section>
  );
}

type Applied = Record<string, string>;

/** One chip per filter in use (age and height as one range each); each removes its filter. */
export function ActiveFilters({ applied, search, onRemove }: { applied: Applied; search: string | null; onRemove: (keys: string[]) => void }) {
  const { t } = useI18n();
  const labels = useLabels();
  const pick = (map: Record<string, string>, value: string) => map[value] ?? value;
  const chips: { keys: string[]; text: string }[] = [];
  const range = (min: string, max: string, show: (value: string) => string) =>
    min && max ? `${show(min)}–${show(max)}` : min ? `${show(min)}+` : `≤ ${show(max)}`;
  if (search) chips.push({ keys: ['q'], text: `“${search}”` });
  if (applied.gender) chips.push({ keys: ['gender'], text: pick(labels.genderLabels, applied.gender) });
  if (applied.ageMin || applied.ageMax) chips.push({ keys: ['ageMin', 'ageMax'], text: t('browse.chip.age', { range: range(applied.ageMin ?? '', applied.ageMax ?? '', (v) => v) }) });
  if (applied.heightMin || applied.heightMax) {
    chips.push({
      keys: ['heightMin', 'heightMax'],
      text: t('browse.chip.height', { range: range(applied.heightMin ?? '', applied.heightMax ?? '', (v) => formatHeight(t, Number(v))) }),
    });
  }
  const single: [string, AppTextKey, Record<string, string> | 'language' | 'caste'][] = [
    ['maritalStatus', 'details.marital', labels.maritalLabels],
    ['motherTongue', 'details.motherTongue', 'language'],
    ['religion', 'details.religion', labels.religionLabels],
    ['timeline', 'details.timeline', labels.timelineLabels],
    ['languages', 'memberPage.languages', 'language'],
    ['childrenPlan', 'details.children', labels.childrenLabels],
    ['relocation', 'details.relocation', labels.relocationLabels],
    ['communityOpenness', 'details.community', labels.communityLabels],
    ['familyInvolvement', 'details.involvement', labels.involvementLabels],
    ['caste', 'details.caste', 'caste'],
    ['diet', 'details.diet', labels.dietLabels],
    ['smoking', 'details.smoking', labels.habitLabels],
    ['drinking', 'details.drinking', labels.habitLabels],
  ];
  for (const [key, label, values] of single) {
    const value = applied[key];
    if (!value) continue;
    const shown =
      values === 'caste'
        ? suggestionLabel(t, 'caste', value)
        : values === 'language'
          ? value.split(',').map((language) => suggestionLabel(t, 'spokenLanguage', language)).join(', ')
          : pick(values, value);
    chips.push({ keys: [key], text: `${t(label)}: ${shown}` });
  }
  if (applied.selfieVerified) chips.push({ keys: ['selfieVerified'], text: t('browse.selfieOnly') });
  if (!chips.length) return null;
  return (
    <ul className="m-filter-chips" aria-label={t('browse.filters.applied')}>
      {chips.map((chip) => (
        <li key={chip.keys.join()}>
          <span>{chip.text}</span>
          <button type="button" aria-label={t('browse.filters.remove', { filter: chip.text })} onClick={() => onRemove(chip.keys)}>
            <X size={14} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}
