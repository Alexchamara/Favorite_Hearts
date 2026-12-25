/**
 * Comparing profiles (owner, 2 Dec 2026; packages/shared/src/compare.ts): each aspect against the member's choices,
 * as a match, partly, different or unknown. No figure for the whole (pricing v1.1, 24 Dec 2026).
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compareProfile, type CompareChoices } from '@fh/shared';

const choices: CompareChoices = {
  ageMin: 25,
  ageMax: 32,
  heightMin: 150,
  heightMax: 175,
  religion: null,
  own: {
    religion: 'buddhist',
    values: ['family', 'honesty'],
    timeline: 'within_1_2_years',
    relocation: 'prefer_to_stay',
    languages: ['Sinhala', 'English'],
    childrenPlan: 'would_like',
    familyInvolvement: 'decide_together',
    diet: 'vegetarian',
    smoking: 'never',
    drinking: 'occasionally',
  },
};
const outcome = (result: ReturnType<typeof compareProfile>, aspect: string) => result.find((a) => a.aspect === aspect)!.outcome;

describe('comparing profiles', () => {
  test('values: half of all that either chose is a match, fewer is partly, none is different', () => {
    const values = (mine: string[], theirs: string[]) => outcome(compareProfile({ own: { values: mine } }, { values: theirs }), 'values');
    assert.equal(values(['family'], ['family']), 'match');
    assert.equal(values(['family', 'honesty'], ['family']), 'match');
    assert.equal(values(['family', 'honesty'], ['family', 'kindness']), 'partial');
    assert.equal(values(['family'], ['kindness']), 'differs');
    assert.equal(values([], ['family']), 'unknown');
  });

  test('every aspect against the preferences and the member’s own answers', () => {
    const close = compareProfile(choices, {
      age: 29,
      heightCm: '160.0',
      religion: 'buddhist',
      values: ['family', 'honesty', 'kindness'],
      timeline: 'ready',
      relocation: 'open_to_relocating',
      languages: ['sinhala'],
      childrenPlan: 'open_to_discussing',
      familyInvolvement: 'family_involved',
      diet: 'vegetarian',
      smoking: 'never',
      drinking: 'never',
    });
    assert.deepEqual(
      close.map((a) => [a.aspect, a.outcome]),
      [
        ['values', 'match'],
        ['age', 'match'],
        ['height', 'match'],
        ['faith', 'match'],
        ['marital', 'unknown'],
        ['timeline', 'partial'],
        ['relocation', 'match'],
        ['languages', 'match'],
        ['children', 'partial'],
        ['family', 'partial'],
        ['lifestyle', 'partial'],
      ],
    );
    assert.equal(/score|matched|"known|\d/.test(JSON.stringify(close)), false, 'no score, count or percentage');
  });

  test('differences, and nothing known when nothing is shared', () => {
    const far = compareProfile(choices, { age: 40, heightCm: 190, religion: 'christian', values: ['adventure'], timeline: 'within_2_3_years', languages: ['French'], childrenPlan: 'do_not_want' });
    for (const aspect of ['values', 'age', 'height', 'faith', 'languages', 'children']) assert.equal(outcome(far, aspect), 'differs', aspect);
    assert.equal(outcome(far, 'timeline'), 'partial', 'neighbouring timelines are close');
    const blank = compareProfile({ own: {} }, { religion: 'prefer_not_to_say' });
    assert.ok(blank.every((a) => a.outcome === 'unknown'));
  });
});
