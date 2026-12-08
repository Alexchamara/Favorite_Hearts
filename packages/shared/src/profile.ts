/**
 * Validation for profiles, private contacts and invitations. The API always re-validates with
 * these schemas; the member app uses the same ones in its forms. Limits follow spec 5.3.
 */
import { z } from 'zod';
import { normalizeEmail, normalizePhone } from './contact.ts';
import {
  CHILDREN_PLANS,
  COMMUNITY_OPENNESS,
  CONTACT_KINDS,
  CONTACT_PERSONS,
  DIETS,
  DOCUMENT_TYPES,
  FAMILY_INVOLVEMENT,
  GENDERS,
  HABIT_FREQUENCIES,
  HOROSCOPE_IMPORTANCE,
  INCOME_RANGES,
  INVITATION_CHANNELS,
  MANAGER_RELATIONSHIPS,
  MARITAL_STATUSES,
  PROFILE_VALUES,
  RELIGIONS,
  RELOCATION_PREFERENCES,
  SOCIAL_PLATFORMS,
  TIMELINES,
} from './domain.ts';
import { canonical, HOBBIES, OCCUPATIONS, PARENT_OCCUPATIONS, SPOKEN_LANGUAGES } from './lists.ts';

export const MIN_AGE = 18;
export const MAX_AGE = 100;
export const MIN_HEIGHT_CM = 100;
export const MAX_HEIGHT_CM = 230;

/** Whole years between an ISO date (YYYY-MM-DD) and `today`. */
export function ageOn(birthDate: string, today: Date = new Date()): number {
  const [y, m, d] = birthDate.split('-').map(Number) as [number, number, number];
  let age = today.getUTCFullYear() - y;
  if (today.getUTCMonth() + 1 < m || (today.getUTCMonth() + 1 === m && today.getUTCDate() < d)) age -= 1;
  return age;
}

// Messages are catalogue keys (text.ts). A limit without its own message gets one per kind of problem, with the limit
// filled in ("Keep it to 80 characters or fewer."), in the reader's language.
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullable();
const choice = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values, { error: 'validation.chooseOption' });
const upTo = <T extends z.ZodType>(item: T, max: number) => z.array(item).max(max);
/** A value from one of the shared lists (lists.ts), stored in the list's own spelling when it matches one. */
const listed = (list: readonly string[], min: number, max: number) => text(min, max).transform((value) => canonical(list, value));
const birthDate = z.iso.date().refine((value) => {
  const age = ageOn(value);
  return age >= MIN_AGE && age <= MAX_AGE;
}, 'validation.candidateAge');

export const profileCreateSchema = z.discriminatedUnion('management', [
  z.object({ management: z.literal('self'), adultDeclared: z.literal(true) }),
  z.object({
    management: z.literal('manager'),
    relationship: z.enum(MANAGER_RELATIONSHIPS),
    /** §5 / §4: the manager declares the candidate is 18+ and that they may publish and share. */
    authorityDeclared: z.literal(true),
    /**
     * The candidate's email, optional (owner, 20 Nov 2026). Kept as a private, unshared contact; the candidate is
     * invited there when the manager finishes setting the profile up.
     */
    candidateEmail: z
      .string()
      .trim()
      .max(150)
      .optional()
      .transform((value, ctx) => {
        if (!value) return undefined;
        const email = normalizeEmail(value);
        if (!email) {
          ctx.addIssue({ code: 'custom', message: 'validation.candidateEmail' });
          return z.NEVER;
        }
        return email;
      }),
  }),
]);
export type ProfileCreateInput = z.input<typeof profileCreateSchema>;

/** Editable fields; every one optional so the wizard can save step by step. */
export const profileFieldsSchema = z
  .object({
    displayName: text(2, 60),
    gender: choice(GENDERS),
    birthDate,
    /**
     * The candidate's age instead of a birth date (owner, 20 Nov 2026): the API stores the birth date that many years
     * before today, so everything that works from the birth date keeps working. Never sent with birthDate.
     */
    age: z.number({ error: 'validation.candidateAge' }).int('validation.candidateAge').min(MIN_AGE, 'validation.candidateAge').max(MAX_AGE, 'validation.candidateAge'),
    countryCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/, 'validation.country'),
    region: optionalText(80),
    /** Optional since 20 Nov 2026 (owner): the district or region is enough. */
    city: text(1, 80).nullable(),
    occupation: listed(OCCUPATIONS, 1, 100),
    education: text(1, 200),
    heightCm: z
      .number({ error: 'validation.heightNumber' })
      .refine((height) => Number.isInteger(Math.round(height * 10)) && Math.abs(height * 10 - Math.round(height * 10)) < 1e-6, 'validation.heightWhole')
      .min(MIN_HEIGHT_CM, 'validation.heightRange')
      .max(MAX_HEIGHT_CM, 'validation.heightRange'),
    maritalStatus: choice(MARITAL_STATUSES),
    religion: choice(RELIGIONS),
    languages: upTo(listed(SPOKEN_LANGUAGES, 1, 40), 10),
    motherTongue: listed(SPOKEN_LANGUAGES, 1, 80).nullable(),
    bio: text(20, 600),
    familyStory: optionalText(600),
    values: upTo(choice(PROFILE_VALUES), 5),
    /** Picked from the hobby list or the member's own words, up to six. */
    hobbies: upTo(listed(HOBBIES, 1, 50), 6),
    timeline: choice(TIMELINES),
    relocation: choice(RELOCATION_PREFERENCES),
    motherName: optionalText(80),
    motherOccupation: listed(PARENT_OCCUPATIONS, 1, 100).nullable(),
    fatherName: optionalText(80),
    fatherOccupation: listed(PARENT_OCCUPATIONS, 1, 100).nullable(),
    sisters: upTo(text(1, 100), 12),
    brothers: upTo(text(1, 100), 12),
    incomeRange: choice(INCOME_RANGES),
    communityOpenness: choice(COMMUNITY_OPENNESS).nullable(),
    diet: choice(DIETS).nullable(),
    smoking: choice(HABIT_FREQUENCIES).nullable(),
    drinking: choice(HABIT_FREQUENCIES).nullable(),
    childrenPlan: choice(CHILDREN_PLANS).nullable(),
    familyInvolvement: choice(FAMILY_INVOLVEMENT).nullable(),
    horoscopeImportance: choice(HOROSCOPE_IMPORTANCE),
    /** "Open to horoscope discussions" (owner, 2 Dec 2026), shown as a tag on the profile. */
    openToHoroscope: z.boolean(),
    /** §6: optional, only with explicit consent; null removes it. */
    caste: z
      .object({
        value: text(1, 80),
        consent: z.literal(true, { error: 'validation.casteConsent' }),
      })
      .nullable(),
    /** The self-managed candidate's own 18+ declaration (managers declare when creating). */
    adultDeclared: z.literal(true),
  })
  .partial()
  .strict();

const oneWayToGiveAge = (input: { age?: unknown; birthDate?: unknown }) => input.age === undefined || input.birthDate === undefined;

/** The fields as the member edits them (no version): the app checks a step's values with it before saving. */
export const profileEditSchema = profileFieldsSchema.refine(oneWayToGiveAge, { path: ['age'], error: 'validation.candidateAge' });

export const profileUpdateSchema = profileFieldsSchema
  .extend({
    /** Optimistic concurrency (spec A05): the version the edit was based on. */
    version: z.number().int().positive(),
  })
  .refine(oneWayToGiveAge, { path: ['age'], error: 'validation.candidateAge' });
export type ProfileUpdateInput = z.input<typeof profileUpdateSchema>;

/**
 * What each setup step needs before the next one opens (owner, 20 Nov 2026). Religion and income always have a value
 * (they default to "prefer not to say"); the lifestyle answers are required by the wizard and by Finish, not by
 * publishing, so profiles published before keep their place.
 */
export const ESSENTIALS_REQUIRED = ['displayName', 'gender', 'birthDate', 'maritalStatus', 'countryCode', 'occupation', 'education', 'heightCm'] as const;
export const STORY_REQUIRED = ['bio', 'diet', 'drinking', 'smoking', 'childrenPlan', 'familyInvolvement', 'communityOpenness'] as const;

const blank = (value: unknown) => value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

/** The required fields still empty, per step. */
export function setupMissing(fields: Record<string, unknown>): { essentials: string[]; story: string[] } {
  return {
    essentials: ESSENTIALS_REQUIRED.filter((key) => blank(fields[key])),
    story: STORY_REQUIRED.filter((key) => blank(fields[key])),
  };
}

/** Step 5: the member confirms everything is right before finishing. */
export const finishSetupSchema = z.object({ confirm: z.literal(true, { error: 'validation.confirmDetails' }) }).strict();

/** Social links: a username or an HTTPS link, at most 300 characters (spec 5.3). */
const SOCIAL_PREFIX: Record<(typeof SOCIAL_PLATFORMS)[number], string | null> = {
  instagram: 'https://instagram.com/',
  facebook: 'https://facebook.com/',
  linkedin: 'https://linkedin.com/in/',
  tiktok: 'https://tiktok.com/@',
  youtube: 'https://youtube.com/@',
  x: 'https://x.com/',
  website: null,
};

export function normalizeSocial(platform: (typeof SOCIAL_PLATFORMS)[number], raw: string): string | null {
  const value = raw.trim();
  const prefix = SOCIAL_PREFIX[platform];
  if (prefix && /^@?[A-Za-z0-9_.-]{1,80}$/.test(value)) return prefix + value.replace(/^@/, '');
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const href = url.toString();
  return href.length <= 300 ? href : null;
}

export const contactSchema = z
  .object({
    person: z.enum(CONTACT_PERSONS),
    kind: z.enum(CONTACT_KINDS),
    platform: z.enum(SOCIAL_PLATFORMS).optional(),
    value: z.string().trim().min(1).max(300),
    shareWithConnections: z.boolean().default(true),
  })
  .transform((contact, ctx) => {
    const value = normalizeContactValue(contact.kind, contact.platform, contact.value);
    if (!value) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: contactValueMessage(contact.kind) });
      return z.NEVER;
    }
    return { ...contact, platform: contact.kind === 'social' ? contact.platform : undefined, value };
  });
export type ContactInput = z.input<typeof contactSchema>;

/** A contact's value in its stored form (phone in E.164, email lower-cased, social as its link), or null if invalid. */
export function normalizeContactValue(
  kind: (typeof CONTACT_KINDS)[number],
  platform: (typeof SOCIAL_PLATFORMS)[number] | null | undefined,
  raw: string,
): string | null {
  if (kind === 'phone') return normalizePhone(raw);
  if (kind === 'email') return normalizeEmail(raw);
  return platform ? normalizeSocial(platform, raw) : null;
}

export const contactValueMessage = (kind: (typeof CONTACT_KINDS)[number]) =>
  kind === 'social' ? 'validation.socialLink' : kind === 'phone' ? 'validation.phone' : 'validation.email';

/**
 * Sharing (the candidate decides, section 4) and, since the owner's review notes of 7 Dec 2026, the value itself: the
 * manager corrects a candidate's saved email or mobile on Trust & access. The value is checked against the contact's
 * own kind by the route.
 */
export const contactUpdateSchema = z
  .object({ shareWithConnections: z.boolean().optional(), value: z.string().trim().min(1).max(300).optional() })
  .strict()
  .refine((input) => input.shareWithConnections !== undefined || input.value !== undefined, { message: 'validation.required' });

export const invitationCreateSchema = z
  .object({ channel: z.enum(INVITATION_CHANNELS), contact: z.string().trim().min(3).max(150) })
  .transform((input, ctx) => {
    const contact = input.channel === 'email' ? normalizeEmail(input.contact) : normalizePhone(input.contact);
    if (!contact) {
      ctx.addIssue({ code: 'custom', path: ['contact'], message: input.channel === 'email' ? 'validation.candidateEmail' : 'validation.candidatePhone' });
      return z.NEVER;
    }
    return { channel: input.channel, contact };
  });

/** The invitation token from the link: 43 URL-safe characters (32 random bytes). */
export const invitationTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'validation.invitationLink');
export const invitationCodeSchema = z.object({
  token: invitationTokenSchema,
  code: z.string().trim().regex(/^\d{6}$/, 'validation.code'),
});

/** The candidate's one switch for the manager (owner, 2 Dec 2026): uploading photos. Editing and interests stay on. */
export const managerPermissionsSchema = z.object({ canUploadPhotos: z.boolean() }).strict();

export const documentTypeSchema = z.enum(DOCUMENT_TYPES);
export const verificationDecisionSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approved') }),
  z.object({ decision: z.literal('rejected'), reason: text(3, 300) }),
]);
