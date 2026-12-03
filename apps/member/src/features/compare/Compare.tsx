/**
 * Compare profiles (owner, 2 Dec 2026): the tray that appears once a card's "Compare profiles" is ticked, and the
 * compare window: a quick summary first, then each profile (up to 3) with a way to remove it or open its full profile,
 * its summary and its detailed breakdown against what the member chose (their Discover preferences and their own
 * profile; packages/shared/src/compare.ts).
 */
import { useState } from 'react';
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
            <ol>
              {ranked.map(({ id, view, comparison }) => (
                <li key={id}>
                  <strong>{view!.displayName ?? t('member.member')}</strong>
                  <span>{summaryLine(t, comparison!)}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
        <div className="m-compare-columns">
          {rows.map(({ id, view, comparison, query }) => (
            <article className="m-compare-column" key={id} aria-label={view?.displayName ?? t('member.member')}>
              <div className="m-compare-column-head">
                <div>
                  <h3>
                    {view?.displayName ?? t('member.member')}
                    {view?.age ? `, ${view.age}` : ''}
                  </h3>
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

function summaryLine(t: ReturnType<typeof useI18n>['t'], comparison: ProfileComparison): string {
  if (comparison.score === null) return t('compare.notEnough');
  return t('compare.aligns', { score: comparison.score, known: comparison.known });
}
