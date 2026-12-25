/**
 * Rules the owner can change on the admin site (docs/ADMIN-PANEL-PLAN.md, phase admin-6). Each has bounds, a default
 * (the value decided in OWNER-DECISIONS, which the database is seeded with) and, where the app's texts name it, the
 * text placeholder it fills. The database keeps the live value (platform_setting, read by app.setting_int); the API
 * and the member app read it through GET /api/v1/rules. The public website is built ahead of time, so its pages show
 * the defaults until it is rebuilt.
 */
import { RENEWAL_GRACE_DAYS, RENEWAL_WINDOW_DAYS } from './billing.ts';
import { MAX_PHOTOS } from './domain.ts';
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
  /** On (1) or off (0): the Rules screen shows a choice instead of a number. */
  onOff?: true;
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
    help: 'How many profiles a member without a plan can save. Each plan has its own limit (Money, Plans). Saved ones above a lower limit stay.',
    min: 5,
    max: 100,
    default: SHORTLIST_LIMIT,
    unit: 'profiles',
    textVar: 'shortlistLimit',
    source: 'Pricing v1.1, 24 Dec 2026',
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
  consent_withdrawal_grace_days: {
    label: 'Connections after a candidate withdraws consent',
    help: 'When a candidate withdraws consent, the profile is hidden and its pending requests are withdrawn at once; its connections end after this many days. 0 ends them at once.',
    min: 0,
    max: 30,
    default: 7,
    unit: 'days',
    source: 'Owner, 2 Dec 2026',
  },
  boost_enabled: {
    label: 'Sell Boosts',
    help: 'Off: nobody can order a Boost. Orders already made can still be paid and approved, Boosts that run or wait continue, and members can still start the Boosts included in their plan.',
    min: 0,
    max: 1,
    default: 1,
    unit: '',
    source: 'Pricing v1.1, 24 Dec 2026',
    onOff: true,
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
  if ('onOff' in setting && value !== 0 && value !== 1) return 'On or off.';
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
