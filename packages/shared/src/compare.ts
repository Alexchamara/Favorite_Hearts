/**
 * Comparing profiles (owner, 2 Dec 2026): up to 3 at a time, each held against what the member chose: the age, height,
 * faith and marital status in their Discover preferences, and their own profile's values, marriage timeline,
 * relocation, languages, plans for children, family involvement and everyday life. Each aspect is a match, a partial
 * match, a difference, or unknown (no preference set, or the information is not shared). The overall figure counts a
 * partial match as half and leaves unknown aspects out. Pure functions: the member app runs them on data it already has.
 */
import type { CHILDREN_PLANS, DIETS, FAMILY_INVOLVEMENT, HABIT_FREQUENCIES, MARITAL_STATUSES, RELIGIONS, RELOCATION_PREFERENCES, TIMELINES } from './domain.ts';

/**
 * The shared values score: values both chose, out of all values either chose, as a whole percent; null when either
 * side chose none.
 */
export function sharedValuesScore(mine: readonly string[] | null | undefined, theirs: readonly string[] | null | undefined): number | null {
  if (!mine?.length || !theirs?.length) return null;
  const a = new Set(mine);
  const b = new Set(theirs);
  const shared = [...a].filter((value) => b.has(value)).length;
  return Math.round((shared / new Set([...a, ...b]).size) * 100);
}

type Religion = (typeof RELIGIONS)[number];
type Timeline = (typeof TIMELINES)[number];
type Relocation = (typeof RELOCATION_PREFERENCES)[number];
type Habit = (typeof HABIT_FREQUENCIES)[number];

/** One side of the comparison: a profile's own answers. */
export type CompareProfile = {
  age?: number | null;
  heightCm?: number | string | null;
  religion?: Religion | null;
  maritalStatus?: (typeof MARITAL_STATUSES)[number] | null;
  values?: readonly string[] | null;
  timeline?: Timeline | null;
  relocation?: Relocation | null;
  languages?: readonly string[] | null;
  motherTongue?: string | null;
  childrenPlan?: (typeof CHILDREN_PLANS)[number] | null;
  familyInvolvement?: (typeof FAMILY_INVOLVEMENT)[number] | null;
  diet?: (typeof DIETS)[number] | null;
  smoking?: Habit | null;
  drinking?: Habit | null;
};

/** What the member is looking for: their Discover preferences (all optional) and their own profile. */
export type CompareChoices = {
  ageMin?: number | null;
  ageMax?: number | null;
  heightMin?: number | null;
  heightMax?: number | null;
  religion?: Religion | null;
  maritalStatus?: (typeof MARITAL_STATUSES)[number] | null;
  own: CompareProfile;
};

export const COMPARE_ASPECTS = ['values', 'age', 'height', 'faith', 'marital', 'timeline', 'relocation', 'languages', 'children', 'family', 'lifestyle'] as const;
export type CompareAspect = (typeof COMPARE_ASPECTS)[number];
export type CompareOutcome = 'match' | 'partial' | 'differs' | 'unknown';
export type AspectResult = { aspect: CompareAspect; outcome: CompareOutcome; /** The shared values score, for "values". */ score?: number | null };
export type ProfileComparison = { aspects: AspectResult[]; matched: number; known: number; /** 0–100, or null when nothing is known. */ score: number | null };

const has = <T>(value: T | null | undefined): value is T => value !== null && value !== undefined && value !== ('prefer_not_to_say' as never);
const TIMELINE_ORDER: Timeline[] = ['ready', 'within_1_2_years', 'within_2_3_years'];

function within(value: number | null | undefined, min: number | null | undefined, max: number | null | undefined): CompareOutcome {
  if (!has(min) && !has(max)) return 'unknown';
  if (!has(value)) return 'unknown';
  return (has(min) && value < min) || (has(max) && value > max) ? 'differs' : 'match';
}

const same = <T>(a: T | null | undefined, b: T | null | undefined, otherwise: CompareOutcome = 'differs'): CompareOutcome =>
  !has(a) || !has(b) ? 'unknown' : a === b ? 'match' : otherwise;

export function compareProfile(choices: CompareChoices, target: CompareProfile): ProfileComparison {
  const own = choices.own;
  const aspects: AspectResult[] = [];

  const score = sharedValuesScore(own.values, target.values);
  aspects.push({ aspect: 'values', outcome: score === null ? 'unknown' : score >= 50 ? 'match' : score > 0 ? 'partial' : 'differs', score });
  aspects.push({ aspect: 'age', outcome: within(target.age, choices.ageMin, choices.ageMax) });
  aspects.push({ aspect: 'height', outcome: within(has(target.heightCm) ? Number(target.heightCm) : null, choices.heightMin, choices.heightMax) });
  // Faith: the preference when set, otherwise the member's own.
  aspects.push({ aspect: 'faith', outcome: same(choices.religion ?? own.religion, target.religion) });
  aspects.push({ aspect: 'marital', outcome: has(choices.maritalStatus) ? same(choices.maritalStatus, target.maritalStatus) : 'unknown' });

  let timeline: CompareOutcome = 'unknown';
  if (has(own.timeline) && has(target.timeline)) {
    if (own.timeline === target.timeline) timeline = 'match';
    else if (own.timeline === 'open_to_discussing' || target.timeline === 'open_to_discussing') timeline = 'partial';
    else timeline = Math.abs(TIMELINE_ORDER.indexOf(own.timeline) - TIMELINE_ORDER.indexOf(target.timeline)) === 1 ? 'partial' : 'differs';
  }
  aspects.push({ aspect: 'timeline', outcome: timeline });

  // Relocation: someone willing to move fits anyone; two who prefer to stay fit only if they live near each other.
  let relocation: CompareOutcome = 'unknown';
  if (has(own.relocation) && has(target.relocation)) {
    relocation =
      own.relocation === 'open_to_relocating' || target.relocation === 'open_to_relocating' ? 'match' : 'partial';
  }
  aspects.push({ aspect: 'relocation', outcome: relocation });

  const spoken = (p: CompareProfile) => new Set([...(p.languages ?? []), ...(p.motherTongue ? [p.motherTongue] : [])].map((l) => l.toLowerCase()));
  const mine = spoken(own);
  const theirs = spoken(target);
  aspects.push({
    aspect: 'languages',
    outcome: !mine.size || !theirs.size ? 'unknown' : [...mine].some((language) => theirs.has(language)) ? 'match' : 'differs',
  });

  let children: CompareOutcome = same(own.childrenPlan, target.childrenPlan);
  if (children === 'differs' && (own.childrenPlan === 'open_to_discussing' || target.childrenPlan === 'open_to_discussing')) children = 'partial';
  aspects.push({ aspect: 'children', outcome: children });
  aspects.push({ aspect: 'family', outcome: same(own.familyInvolvement, target.familyInvolvement, 'partial') });

  const habits = (['diet', 'smoking', 'drinking'] as const).filter((key) => has(own[key]) && has(target[key]));
  const alike = habits.filter((key) => own[key] === target[key]).length;
  aspects.push({ aspect: 'lifestyle', outcome: !habits.length ? 'unknown' : alike === habits.length ? 'match' : alike > 0 ? 'partial' : 'differs' });

  const counted = aspects.filter((a) => a.outcome !== 'unknown');
  const matched = counted.reduce((sum, a) => sum + (a.outcome === 'match' ? 1 : a.outcome === 'partial' ? 0.5 : 0), 0);
  return { aspects, matched, known: counted.length, score: counted.length ? Math.round((matched / counted.length) * 100) : null };
}
