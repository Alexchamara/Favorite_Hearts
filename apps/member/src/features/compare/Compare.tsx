/**
 * Compare profiles (owner, 2 Dec 2026): the tray that appears once a card's "Compare profiles" is ticked, and the
 * compare window: a quick summary first, then each profile (up to 3) with a way to remove it or open its full profile,
 * its summary and its detailed breakdown against what the member chose (their Discover preferences and their own
 * profile; packages/shared/src/compare.ts).
 */
import { useState, type ReactNode } from 'react';
import { useQueries } from '@tanstack/react-query';
import { ArrowRight, CircleCheck, CircleDashed, CircleMinus, CircleX, Scale, X } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import {
  compareProfile,
  type CompareChoices,
  type CompareOutcome,
  type MemberProfileView,
  type ProfileComparison,
  type ProfileView,
} from '@fh/shared';
import { Loading, Notice } from '@/components/layout';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { keys } from '@/lib/queries';
import { withAs } from '@/features/browse/acting';
import { usePlaceOf } from '@/features/browse/MemberCard';
import { suggestionLabel } from '@/features/profile/options';
import { clearCompare, MAX_COMPARE, removeFromCompare, useCompare } from './store';

/** Fixed above the dock while profiles are picked: how many, compare, or clear. */
export function CompareTray({ acting }: { acting: ProfileView | null }) {
  const picked = useCompare();
  const [open, setOpen] = useState(false);
  const { t } = useI18n();
  if (!picked.length) return null;
  return (
    <>
      <div className="m-compare-tray" role="region" aria-label={t('compare.tray')}>
        <Scale size={18} aria-hidden="true" />
        <span>{t('compare.count', { count: picked.length, max: MAX_COMPARE })}</span>
        <Button className="h-11" disabled={picked.length < 2} onClick={() => setOpen(true)}>
          {t('compare.open')}
        </Button>
        <button type="button" className="m-text" onClick={clearCompare}>
          {t('compare.clear')}
        </button>
      </div>
      {picked.length < 2 && <span className="sr-only">{t('compare.needTwo')}</span>}
      <CompareDialog open={open} onOpenChange={setOpen} acting={acting} />
    </>
  );
}

const OUTCOME_ICON: Record<CompareOutcome, typeof CircleCheck> = {
  match: CircleCheck,
  partial: CircleMinus,
  differs: CircleX,
  unknown: CircleDashed,
};

function CompareDialog({ open, onOpenChange, acting }: { open: boolean; onOpenChange: (open: boolean) => void; acting: ProfileView | null }) {
  const picked = useCompare();
  const placeOf = usePlaceOf();
  // Age (for the summary only, the column shows it beside the name), place, then work.
  const detailsOf = (view: MemberProfileView, withAge = true) =>
    [
      withAge && view.age ? t('details.ageOption', { age: view.age }) : null,
      placeOf(view) || null,
      view.occupation ? suggestionLabel(t, 'occupation', view.occupation) : null,
    ].filter((item): item is string => Boolean(item));
  const [params] = useSearchParams();
  const { t } = useI18n();
  const as = acting?.id ?? null;
  const members = useQueries({
    queries: picked.map((id) => ({
      queryKey: keys.member(id, as),
      queryFn: () => api<MemberProfileView>(`/discover/${id}${as ? `?as=${as}` : ''}`),
      enabled: open,
      retry: false,
    })),
  });
  const number = (key: string) => (params.get(key) ? Number(params.get(key)) : null);
  const f = acting?.fields;
  const choices: CompareChoices = {
    ageMin: number('ageMin'),
    ageMax: number('ageMax'),
    heightMin: number('heightMin'),
    heightMax: number('heightMax'),
    religion: (params.get('religion') as CompareChoices['religion']) || null,
    maritalStatus: (params.get('maritalStatus') as CompareChoices['maritalStatus']) || null,
    own: {
      religion: f?.religion,
      values: f?.values,
      timeline: f?.timeline,
      relocation: f?.relocation,
      languages: f?.languages,
      motherTongue: f?.motherTongue,
      childrenPlan: f?.childrenPlan,
      familyInvolvement: f?.familyInvolvement,
      diet: f?.diet,
      smoking: f?.smoking,
      drinking: f?.drinking,
    },
  };
  const rows = picked.map((id, index) => {
    const query = members[index]!;
    const view = query.data ?? null;
    const comparison = view
      ? compareProfile(choices, { ...view, familyInvolvement: view.family.familyInvolvement, heightCm: view.heightCm })
      : null;
    return { id, view, comparison, query };
  });
  const ranked = rows
    .filter((row) => row.view && row.comparison)
    .sort((a, b) => (b.comparison!.score ?? -1) - (a.comparison!.score ?? -1));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="m-compare-dialog sm:max-w-5xl">
        <DialogHeader>
          <span className="m-kicker uppercase">{t('compare.kicker')}</span>
          <DialogTitle>{t('compare.title')}</DialogTitle>
          <DialogDescription>{t('compare.body')}</DialogDescription>
        </DialogHeader>
        {/* The quick summary first, so nobody has to scroll to see where each one stands. */}
        <section className="m-compare-summary" aria-labelledby="compare-summary">
          <h3 id="compare-summary">{t('compare.summary')}</h3>
          {ranked.length === 0 ? (
            <Loading />
          ) : (
            // A short paragraph per person, best aligned first (owner's review notes, 7 Dec 2026): names and the key
            // figures in bold, their details and the aspects in italics, left aligned.
            <div className="m-compare-summary-text">
              {ranked.map(({ id, view, comparison }) => (
                <SummaryParagraph key={id} name={view!.displayName ?? t('member.member')} details={detailsOf(view!).join(' · ')} comparison={comparison!} />
              ))}
            </div>
          )}
        </section>
        <div className="m-compare-columns">
          {rows.map(({ id, view, comparison, query }) => (
            <article className="m-compare-column" key={id} aria-label={view?.displayName ?? t('member.member')}>
              <div className="m-compare-column-head">
                {/* Name and age large; place and work small under them (owner's review notes, 7 Dec 2026). */}
                <div>
                  <h3>
                    {view?.displayName ?? t('member.member')}
                    {view?.age ? `, ${view.age}` : ''}
                  </h3>
                  {view && detailsOf(view, false).map((detail) => (
                    <p key={detail} className="m-compare-detail">
                      {detail}
                    </p>
                  ))}
                  {comparison && <p className="m-compare-score">{summaryLine(t, comparison)}</p>}
                </div>
                <button
                  type="button"
                  className="m-compare-remove"
                  aria-label={t('compare.remove', { name: view?.displayName ?? t('member.member') })}
                  onClick={() => {
                    removeFromCompare(id);
                    if (picked.length <= 2) onOpenChange(false);
                  }}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
              {query.isPending ? (
                <Loading />
              ) : query.isError ? (
                <Notice tone={query.error instanceof ApiError && query.error.status === 404 ? 'info' : 'error'}>
                  {query.error instanceof ApiError && query.error.status === 404 ? t('compare.gone') : errorMessage(query.error)}
                </Notice>
              ) : (
                comparison && (
                  <>
                    <ul className="m-compare-aspects">
                      {comparison.aspects.map(({ aspect, outcome, score }) => {
                        const Icon = OUTCOME_ICON[outcome];
                        return (
                          <li key={aspect} className={`is-${outcome}`}>
                            <Icon size={17} aria-hidden="true" />
                            <span>
                              <strong>{t(`compare.aspect.${aspect}`)}</strong>
                              <small>
                                {aspect === 'values' && score !== null && score !== undefined
                                  ? t('card.sharedValues', { score })
                                  : t(outcome === 'unknown' && ['age', 'height', 'marital'].includes(aspect) ? 'compare.outcome.noPreference' : `compare.outcome.${outcome}`)}
                              </small>
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                    <Link className="m-btn m-secondary" to={withAs(`/members/${id}`, acting)} onClick={() => onOpenChange(false)}>
                      {t('compare.view')}
                      <ArrowRight size={15} aria-hidden="true" />
                    </Link>
                  </>
                )
              )}
            </article>
          ))}
        </div>
        <p className="m-small-print">{t('compare.note')}</p>
      </DialogContent>
    </Dialog>
  );
}

/** One person's quick summary: how aligned, then where closest and where different. */
function SummaryParagraph({ name, details, comparison }: { name: string; details: string; comparison: ProfileComparison }) {
  const { t, rich } = useI18n();
  const tags = { strong: (words: ReactNode) => <strong>{words}</strong>, em: (words: ReactNode) => <em>{words}</em> };
  const aspects = (outcome: CompareOutcome) =>
    comparison.aspects
      .filter((aspect) => aspect.outcome === outcome)
      // Mid-sentence, so in lower case ("shared values, faith"); Sinhala and Tamil have no case and stay as they are.
      .map((aspect) => t(`compare.aspect.${aspect.aspect}`).toLocaleLowerCase())
      .join(', ');
  const closest = aspects('match');
  const differs = aspects('differs');
  return (
    <p>
      {comparison.score === null
        ? rich(details ? 'compare.summary.notEnough' : 'compare.summary.notEnoughShort', tags, { name, details })
        : rich(details ? 'compare.summary.person' : 'compare.summary.personShort', tags, { name, details, score: comparison.score, known: comparison.known })}
      {closest && <> {rich('compare.summary.closest', tags, { aspects: closest })}</>}
      {differs && <> {rich('compare.summary.differs', tags, { aspects: differs })}</>}
    </p>
  );
}

function summaryLine(t: ReturnType<typeof useI18n>['t'], comparison: ProfileComparison): string {
  if (comparison.score === null) return t('compare.notEnough');
  return t('compare.aligns', { score: comparison.score, known: comparison.known });
}
