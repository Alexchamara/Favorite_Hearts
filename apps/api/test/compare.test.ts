/**
 * Comparing profiles (owner, 2 Dec 2026; packages/shared/src/compare.ts): each aspect against the member's choices,
 * partial matches as half, unknown aspects left out.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compareProfile, sharedValuesScore, type CompareChoices } from '@fh/shared';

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
const outcome = (result: ReturnType<typeof compareProfile>, aspect: string) => result.aspects.find((a) => a.aspect === aspect)!.outcome;

describe('comparing profiles', () => {
  test('the shared values score is shared over all values either chose', () => {
    assert.equal(sharedValuesScore(['family', 'honesty'], ['family', 'kindness']), 33);
    assert.equal(sharedValuesScore(['family'], ['family']), 100);
    assert.equal(sharedValuesScore([], ['family']), null);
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
      close.aspects.map((a) => [a.aspect, a.outcome]),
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
    assert.equal(close.known, 10, 'no marital preference was set, so it is left out');
    assert.equal(close.score, 80);
  });

  test('differences, and nothing known when nothing is shared', () => {
    const far = compareProfile(choices, { age: 40, heightCm: 190, religion: 'christian', values: ['adventure'], timeline: 'within_2_3_years', languages: ['French'], childrenPlan: 'do_not_want' });
    for (const aspect of ['values', 'age', 'height', 'faith', 'languages', 'children']) assert.equal(outcome(far, aspect), 'differs', aspect);
    assert.equal(outcome(far, 'timeline'), 'partial', 'neighbouring timelines are close');
    assert.equal(far.score, 7);
    const blank = compareProfile({ own: {} }, { religion: 'prefer_not_to_say' });
    assert.deepEqual([blank.known, blank.score], [0, null]);
  });
});
