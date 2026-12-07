/**
 * Wording for the shared value lists (@fh/shared domain.ts), in the reader's language. Each value's label is the key
 * `option.<list>.<value>` in the `app` catalogue (packages/shared/src/i18n), so the reviewer corrects it in the
 * spreadsheet. Values are stored as they are; only their labels change with the language. Staff screens get English.
 */
import { useMemo } from 'react';
import {
  CHILDREN_PLANS,
  COMMUNITY_OPENNESS,
  CONTACT_KINDS,
  CONTACT_PERSONS,
  DIETS,
  DOCUMENT_TYPES,
  EDUCATION_LEVELS,
  FAMILY_INVOLVEMENT,
  GENDERS,
  HABIT_FREQUENCIES,
  HOROSCOPE_IMPORTANCE,
  INCOME_RANGES,
  INTEREST_STATUSES,
  MANAGER_RELATIONSHIPS,
  MARITAL_STATUSES,
  PROFILE_STATUSES,
  PROFILE_VALUES,
  RELIGIONS,
  RELOCATION_PREFERENCES,
  REPORT_CATEGORIES,
  SOCIAL_PLATFORMS,
  TIMELINES,
  VERIFICATION_STATUSES,
  listKey,
  type Language,
} from '@fh/shared';
import { englishText, hasText, textIn, useI18n, type AppTextKey, type Translate } from '@/lib/i18n';
import countryList from './countries.json';

/** Each list by the name screens use (statusLabels[status]), with its catalogue group and values. */
const LISTS = {
  genderLabels: ['gender', GENDERS],
  maritalLabels: ['marital', MARITAL_STATUSES],
  religionLabels: ['religion', RELIGIONS],
  timelineLabels: ['timeline', TIMELINES],
  relocationLabels: ['relocation', RELOCATION_PREFERENCES],
  incomeLabels: ['income', INCOME_RANGES],
  /** Education levels (owner, 20 Nov 2026), stored as keys; older free-text answers show as written. */
  educationLabels: ['education', EDUCATION_LEVELS],
  horoscopeLabels: ['horoscope', HOROSCOPE_IMPORTANCE],
  dietLabels: ['diet', DIETS],
  habitLabels: ['habit', HABIT_FREQUENCIES],
  childrenLabels: ['children', CHILDREN_PLANS],
  involvementLabels: ['involvement', FAMILY_INVOLVEMENT],
  communityLabels: ['community', COMMUNITY_OPENNESS],
  valueLabels: ['value', PROFILE_VALUES],
  relationshipLabels: ['relationship', MANAGER_RELATIONSHIPS],
  statusLabels: ['status', PROFILE_STATUSES],
  documentLabels: ['document', DOCUMENT_TYPES],
  /** A document review's outcome, in the badge's words (section 5: "reviewed", never "government verified"). */
  caseStatusLabels: ['caseStatus', VERIFICATION_STATUSES],
  contactKindLabels: ['contactKind', CONTACT_KINDS],
  contactPersonLabels: ['contactPerson', CONTACT_PERSONS],
  interestStatusLabels: ['interestStatus', INTEREST_STATUSES],
  /** Section 7: the first four hide the content after one report. */
  reportCategoryLabels: ['reportCategory', REPORT_CATEGORIES],
  platformLabels: ['platform', SOCIAL_PLATFORMS],
} as const;

export type LabelSet = { [K in keyof typeof LISTS]: Record<(typeof LISTS)[K][1][number], string> };

/** Field names as members read them (used for "still needed" lists and errors). */
const FIELDS = [
  'displayName', 'gender', 'birthDate', 'countryCode', 'region', 'city', 'occupation', 'education', 'heightCm',
  'maritalStatus', 'bio', 'adultDeclaredAt', 'contactPhone',
  'diet', 'drinking', 'smoking', 'childrenPlan', 'familyInvolvement', 'communityOpenness',
] as const;

export function labelsFor(t: Translate) {
  const lists = Object.fromEntries(
    Object.entries(LISTS).map(([name, [group, values]]) => [
      name,
      Object.fromEntries(values.map((value) => [value, t(`option.${group}.${value}` as AppTextKey)])),
    ]),
  ) as LabelSet;
  const fieldLabels: Record<string, string> = Object.fromEntries(FIELDS.map((field) => [field, t(`field.${field}` as AppTextKey)]));
  return { ...lists, fieldLabels };
}

/** Staff screens only: the same lists, always in English (owner, 3 Nov 2026). Members use useLabels(). */
export const ENGLISH_LABELS = labelsFor(englishText);

/** The value lists' labels in the language on screen. */
export function useLabels() {
  const { t } = useI18n();
  return useMemo(() => labelsFor(t), [t]);
}

/**
 * The manager tag (owner, 2 Dec 2026): "Self-managed", or the manager's relationship to the candidate in plain words
 * ("Managed by mother"). Others never see the manager's name.
 */
export function managerTag(
  t: Translate,
  labels: Pick<LabelSet, 'relationshipLabels'>,
  management: 'self' | 'manager',
  relationship: keyof LabelSet['relationshipLabels'] | null | undefined,
): string {
  return management === 'manager' && relationship
    ? t('memberPage.managedBy', { relationship: labels.relationshipLabels[relationship].toLowerCase() })
    : t('memberPage.selfManaged');
}

/** Whose a contact is, in plain words: the candidate's name, and the manager by relationship ("Mother"). */
export type ContactOwners = { candidate: string; manager: string };

/** The owners of a profile's own contacts, for the profile's people (Step 5, Trust & access). */
export function contactOwners(
  labels: Pick<LabelSet, 'contactPersonLabels' | 'relationshipLabels'>,
  profile: { fields: { displayName?: string | null }; manager: { relationship: keyof LabelSet['relationshipLabels'] } | null },
): ContactOwners {
  return {
    candidate: profile.fields.displayName?.trim() || labels.contactPersonLabels.candidate,
    manager: profile.manager ? labels.relationshipLabels[profile.manager.relationship] : labels.contactPersonLabels.manager,
  };
}

/**
 * A contact labelled with whose it is (owner's review notes, 7 Dec 2026): "Nimali’s phone", "Mother’s email",
 * "Mother’s Instagram", instead of "Phone" alone.
 */
export function contactOwnerLabel(
  t: Translate,
  labels: Pick<LabelSet, 'contactKindLabels' | 'platformLabels'>,
  owners: ContactOwners,
  contact: { person: keyof ContactOwners; kind: keyof LabelSet['contactKindLabels']; platform: keyof LabelSet['platformLabels'] | null },
): string {
  const what =
    contact.kind === 'social' && contact.platform && contact.platform !== 'website'
      ? labels.platformLabels[contact.platform]
      : contact.kind === 'social' && contact.platform
        ? labels.platformLabels[contact.platform].toLowerCase()
        : labels.contactKindLabels[contact.kind].toLowerCase();
  return t('contact.owner', { owner: owners[contact.person], what });
}

/**
 * Spoken languages, occupations, hobbies and education come from the shared lists (@fh/shared lists.ts); Sri Lankan
 * districts are suggestions for the region. The stored value is the English word (or the education key); only the
 * label is translated, and anything not in a list is shown as written.
 */
export { SPOKEN_LANGUAGES } from '@fh/shared';

export const SRI_LANKA_DISTRICTS = [
  'Ampara', 'Anuradhapura', 'Badulla', 'Batticaloa', 'Colombo', 'Galle', 'Gampaha', 'Hambantota', 'Jaffna',
  'Kalutara', 'Kandy', 'Kegalle', 'Kilinochchi', 'Kurunegala', 'Mannar', 'Matale', 'Matara', 'Monaragala',
  'Mullaitivu', 'Nuwara Eliya', 'Polonnaruwa', 'Puttalam', 'Ratnapura', 'Trincomalee', 'Vavuniya',
];

type SuggestionList = 'spokenLanguage' | 'district' | 'occupation' | 'hobby' | 'education' | 'caste';

/** A stored list value in the reader's words when it is one of the list's, otherwise as written. */
export function suggestionLabel(t: Translate, list: SuggestionList, value: string): string {
  const key = `option.${list}.${listKey(value)}`;
  return hasText(key) ? t(key as AppTextKey) : value;
}

/** A shared list as picker options, in the reader's language and alphabetical order. */
export function listOptions(t: Translate, list: SuggestionList, values: readonly string[]): { value: string; label: string }[] {
  return values.map((value) => ({ value, label: suggestionLabel(t, list, value) })).sort((a, b) => a.label.localeCompare(b.label));
}

/** Ages offered in step 2 (owner, 20 Nov 2026: a scrolling list, no birth date). The rules allow up to 100. */
export const AGE_CHOICES = { min: 18, max: 75 } as const;

export function ageOptions(t: Translate, current?: number | null): { value: string; label: string }[] {
  const ages: number[] = [];
  for (let age = AGE_CHOICES.min; age <= AGE_CHOICES.max; age += 1) ages.push(age);
  if (current && !ages.includes(current)) ages.push(current);
  return ages.sort((a, b) => a - b).map((age) => ({ value: String(age), label: t('details.ageOption', { age }) }));
}

/** Heights offered in step 2, every centimetre from 120 to 215, each with its feet and inches (owner, 20 Nov 2026). */
export const HEIGHT_CHOICES = { min: 120, max: 215 } as const;

/** "170 cm (5 ft 7 in)", in the reader's words. */
export function formatHeight(t: Translate, cm: number): string {
  const totalInches = Math.round(cm / 2.54);
  return t('details.heightOption', { cm: Number.isInteger(cm) ? cm : cm.toFixed(1), feet: Math.floor(totalInches / 12), inches: totalInches % 12 });
}

export function heightOptions(t: Translate, current?: number | null): { value: string; label: string }[] {
  const heights: number[] = [];
  for (let cm = HEIGHT_CHOICES.min; cm <= HEIGHT_CHOICES.max; cm += 1) heights.push(cm);
  if (current && !heights.includes(current)) heights.push(current);
  return heights.sort((a, b) => a - b).map((cm) => ({ value: String(cm), label: formatHeight(t, cm) }));
}

/**
 * Countries, in the order of their names in the reader's language. The names are catalogue texts (`country.XX`); the
 * Sinhala drafts came from the Unicode CLDR list, for the reviewer to check, so no browser's own data is relied on.
 */
export function countriesIn(language: Language): { code: string; name: string }[] {
  if (language === 'en') return countryList;
  return countryList
    .map(({ code }) => ({ code, name: textIn(language, `country.${code}` as AppTextKey) }))
    .sort((a, b) => a.name.localeCompare(b.name, language));
}

export function useCountries() {
  const { language } = useI18n();
  return useMemo(() => countriesIn(language), [language]);
}

export const countryNameIn = (countries: { code: string; name: string }[], code: string | null | undefined) =>
  (code && countries.find((country) => country.code === code)?.name) || code || '';

export const options = <T extends string>(labels: Record<T, string>) =>
  (Object.entries(labels) as [T, string][]).map(([value, label]) => ({ value, label }));
