/**
 * Rules the owner can change on the admin site (docs/ADMIN-PANEL-PLAN.md, phase admin-6). Each has bounds, a default
 * (the value decided in OWNER-DECISIONS, which the database is seeded with) and, where the app's texts name it, the
 * text placeholder it fills. The database keeps the live value (platform_setting, read by app.setting_int); the API
 * and the member app read it through GET /api/v1/rules. The public website is built ahead of time, so its pages show
 * the defaults until it is rebuilt.
 */
import { RENEWAL_GRACE_DAYS, RENEWAL_WINDOW_DAYS } from './billing.ts';
import { DEFAULT_MANAGER_CAPACITY, MAX_PHOTOS } from './domain.ts';
import { REQUEST_COOLDOWN_DAYS, SHORTLIST_LIMIT } from './requests.ts';
import { TEXT_CONSTANTS } from './text.ts';

type Setting = {
  label: string;
  /** What changing it does, in one or two sentences (shown on the Rules screen). */
  help: string;
  min: number;
  max: number;
  default: number;
  unit: string;
  /** The text placeholder (TEXT_CONSTANTS) that names this rule, if any. */
  textVar?: string;
  /** Which owner decision it comes from. */
  source: string;
};

export const PLATFORM_SETTINGS = {
  request_cooldown_days: {
    label: 'Wait before asking the same profile again',
    help: 'After a request is declined or withdrawn, or a connection ends, the same pair can send a new request only after this many days.',
    min: 1,
    max: 60,
    default: REQUEST_COOLDOWN_DAYS,
    unit: 'days',
    textVar: 'requestCooldownDays',
    source: 'OWNER-DECISIONS section 4',
  },
  shortlist_limit: {
    label: 'Saved profiles without a plan',
    help: 'How many profiles a member without a plan can save. With a plan there is no limit. Saved ones above a lower limit stay.',
    min: 5,
    max: 100,
    default: SHORTLIST_LIMIT,
    unit: 'profiles',
    textVar: 'shortlistLimit',
    source: 'Owner, 6 Nov 2026',
  },
  max_photos: {
    label: 'Photos per profile',
    help: 'How many photos a profile can have. At most 5 (the profile has five photo places). Photos already above a lower number stay.',
    min: 1,
    max: MAX_PHOTOS,
    default: MAX_PHOTOS,
    unit: 'photos',
    textVar: 'maxPhotos',
    source: 'OWNER-DECISIONS section 7',
  },
  report_hide_serious: {
    label: 'Reports that hide content: serious categories',
    help: 'Explicit content, minors, threats and scams: content is hidden once this many different members report it. 1 hides it at once.',
    min: 1,
    max: 5,
    default: 1,
    unit: 'reports',
    source: 'OWNER-DECISIONS section 7',
  },
  report_hide_other: {
    label: 'Reports that hide content: other categories',
    help: 'Any category: content is hidden once this many different verified members report it.',
    min: 2,
    max: 10,
    default: 3,
    unit: 'reports',
    source: 'OWNER-DECISIONS section 7',
  },
  renewal_window_days: {
    label: 'Renewal opens before the plan ends',
    help: 'A member can renew the same plan only in this many last days of it.',
    min: 1,
    max: 30,
    default: RENEWAL_WINDOW_DAYS,
    unit: 'days',
    textVar: 'renewalWindowDays',
    source: 'Owner, 29 Oct 2026',
  },
  renewal_grace_days: {
    label: 'Access while a renewal waits for review',
    help: 'If a renewal receipt was sent before the plan ended, the plan keeps working for this many days while you review it. 0 turns this off.',
    min: 0,
    max: 14,
    default: RENEWAL_GRACE_DAYS,
    unit: 'days',
    textVar: 'renewalGraceDays',
    source: 'Owner, 29 Oct 2026',
  },
  default_manager_capacity: {
    label: 'Profiles a manager can run (new accounts)',
    help: 'For accounts made from now on. Existing accounts keep their own limit, which you change on the member page.',
    min: 1,
    max: 10,
    default: DEFAULT_MANAGER_CAPACITY,
    unit: 'profiles',
    textVar: 'managerCapacity',
    source: 'OWNER-DECISIONS section 5',
  },
} as const satisfies Record<string, Setting>;

export type SettingKey = keyof typeof PLATFORM_SETTINGS;
export type RuleValues = Record<SettingKey, number>;
export const SETTING_KEYS = Object.keys(PLATFORM_SETTINGS) as SettingKey[];

export const DEFAULT_RULES: RuleValues = Object.fromEntries(SETTING_KEYS.map((key) => [key, PLATFORM_SETTINGS[key].default])) as RuleValues;

export function settingProblem(key: string, value: unknown): string | null {
  if (!(key in PLATFORM_SETTINGS)) return 'Unknown rule.';
  const setting = PLATFORM_SETTINGS[key as SettingKey];
  if (typeof value !== 'number' || !Number.isInteger(value)) return 'Enter a whole number.';
  if (value < setting.min || value > setting.max) return `Between ${setting.min} and ${setting.max} ${setting.unit}.`;
  return null;
}

/** Fills the live values into the text placeholders, so every sentence names the rule as it is now. */
export function applyRulesToTexts(values: Partial<RuleValues>): void {
  for (const key of SETTING_KEYS) {
    const textVar = (PLATFORM_SETTINGS[key] as Setting).textVar;
    const value = values[key];
    if (textVar && typeof value === 'number') TEXT_CONSTANTS[textVar] = value;
  }
}
