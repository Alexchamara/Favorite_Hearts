/**
 * Plans the owner manages and manual payments (OWNER-DECISIONS sections 2, 3 and 9). The database
 * enforces every rule again (drizzle/0009_payment_rules.sql); these schemas give readable answers first.
 */
import { z } from 'zod';
import { CURRENCIES, PAYMENT_CHANNELS, PLAN_TIERS, REFUND_REASONS } from './domain.ts';

/** §3: renewing at the same level opens this many days before the plan ends. */
export const RENEWAL_WINDOW_DAYS = 7;
/** Owner, 25 Dec 2026: 72 hours from the end of the plan, only while a renewal receipt sent before that end waits. */
export const RENEWAL_GRACE_DAYS = 3;
/**
 * Version of the refund terms a payer confirms at the payment step (§9). `refund-v2` (25 Dec 2026, pricing v1.1): renewals
 * start when the current term ends, an upgrade also loses a waiting renewal, and Boosts are covered. Payments started
 * under `refund-v1` keep it.
 */
export const REFUND_TERMS_VERSION = 'refund-v2';
/** Receipts kept per payment: a replacement never deletes the earlier one. */
export const MAX_PAYMENT_PROOFS = 5;

/** §9: LKR arrives by local bank transfer; USD by SWIFT, Wise or PayPal. */
export const CHANNEL_CURRENCY = {
  lkr_bank_transfer: 'LKR',
  usd_swift: 'USD',
  wise: 'USD',
  paypal: 'USD',
} as const satisfies Record<(typeof PAYMENT_CHANNELS)[number], (typeof CURRENCIES)[number]>;

/** What buying a plan does now, by plan level (pricing v1.1): a renewal starts when the current term ends. */
export const PLAN_CHANGE_KINDS = ['new', 'upgrade', 'renewal', 'blocked'] as const;
export const PLAN_BLOCK_REASONS = ['downgrade', 'renewal_window', 'renewal_waiting', 'plan_unavailable'] as const;
/** After a refund the owner decides whether the plan that payment bought ends now (spec 9.3). */
export const REFUND_CONSEQUENCES = ['end_plan', 'keep_plan'] as const;

/** Sri Lanka pays the local price in LKR; everywhere else the diaspora price in USD (§2). */
export const bandForCountry = (country: string) => (country === 'LK' ? 'local' : 'diaspora');

const text = (min: number, max: number, message: string) => z.string().trim().min(min, message).max(max, message);
const optionalNote = z.string().trim().max(1000).optional();
const whole = (min: number, max: number, message: string) => z.number({ error: message }).int(message).min(min, message).max(max, message);
/** An ISO country code: where the payer lives. */
export const residenceCountrySchema = z
  .string({ error: 'validation.residenceCountry' })
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/, 'validation.residenceCountry');
/** Money in minor units (cents): LKR 3,000.00 is 300000. */
const amountMinor = whole(1, 1_000_000_000, 'validation.staff.priceMinor');
const settlementRef = text(3, 100, 'validation.staff.statementLine');

// --- The country of residence (pricing v1.1) --------------------------------------------------------------

export const declareResidenceSchema = z.object({ country: residenceCountrySchema }).strict();
export const residenceChangeSchema = z
  .object({ country: residenceCountrySchema, reason: text(5, 500, 'validation.residenceReason') })
  .strict();
/** The owner: confirm, correct, or accept a change. The note says what was compared, never the evidence itself. */
export const confirmResidenceSchema = z
  .object({ country: residenceCountrySchema, note: z.string().trim().max(300).optional() })
  .strict();
export const declineResidenceSchema = z.object({ reason: text(5, 500, 'validation.staff.residenceDecline') }).strict();

// --- Members --------------------------------------------------------------------------------------------

/** The version of the terms on the member's screen. An app loaded before the terms changed sends an older one, or none. */
const refundTermsVersion = z.string().max(40).optional();

export const startPaymentSchema = z
  .object({
    planId: z.string().min(1, 'validation.choosePlan'),
    channel: z.enum(PAYMENT_CHANNELS, { error: 'validation.paymentChannel' }),
    /** §9: no refunds once a plan is active, except duplicate or mistaken payments and failures on our side. */
    confirmRefundTerms: z.literal(true, { error: 'validation.confirmRefundTerms' }),
    refundTermsVersion,
    /** An upgrade starts on approval, so the unused days of the current plan (and of a waiting renewal) are lost. */
    confirmLostDays: z.boolean().optional(),
    /** The number of days the member was shown; refused if more would be lost by now. */
    lostDaysShown: z.number().int().min(0).max(5000).optional(),
  })
  .strict();

/** Paying for a Boost (owner, 2 Dec 2026): the same transfer, receipt and owner check as a plan. */
export const startBoostSchema = z
  .object({
    channel: z.enum(PAYMENT_CHANNELS, { error: 'validation.paymentChannel' }),
    confirmRefundTerms: z.literal(true, { error: 'validation.confirmRefundTerms' }),
    refundTermsVersion,
  })
  .strict();

/** The owner's price for a Boost in one currency, with its hours; null removes it. */
export const productPriceSchema = z
  .object({
    amountMinor: z.number().int().positive().max(100_000_000).nullable(),
    durationHours: z.number().int().min(1, 'validation.staff.boostHours').max(720, 'validation.staff.boostHours').optional(),
  })
  .strict();
export const featureProfileSchema = z.object({ days: z.number().int().min(1).max(30).optional() }).strict();

/** Starting a Boost the plan includes (pricing v1.1); `left` is how many the member saw left, so a second click cannot use another. */
export const startIncludedBoostSchema = z.object({ left: z.number().int().min(1).max(20) }).strict();

/** Pricing v1.1: every included Boost runs exactly this long. A paid one runs the hours it was quoted. */
export const INCLUDED_BOOST_HOURS = 168;
/** Why a Boost cannot be added now (app.boost_blocked); buying one can also be switched off by the owner. */
const BOOST_ELIGIBILITY = ['not_published', 'hidden', 'not_verified', 'queue_full'] as const;
export const BOOST_BLOCKS = [...BOOST_ELIGIBILITY, 'sales_off'] as const;
export const INCLUDED_BOOST_BLOCKS = [...BOOST_ELIGIBILITY, 'none_left', 'after_plan'] as const;

// --- Owner: plans and prices -------------------------------------------------------------------------------

const planFields = {
  name: text(2, 40, 'validation.staff.planName'),
  description: z.string().trim().max(200).nullable(),
  tier: z.enum(PLAN_TIERS, { error: 'validation.staff.planTier' }),
  /** Higher is better: buying a higher level is an upgrade, a lower one is blocked while a plan is active. */
  level: whole(1, 99, 'validation.staff.planLevel'),
  sortOrder: whole(0, 999, 'validation.staff.planPosition'),
  /** Exact 24-hour days (pricing v1.1). */
  termDays: whole(1, 730, 'validation.staff.planTerm'),
  dailyRequestCap: whole(1, 500, 'validation.staff.planDailyCap'),
  monthlyRequestCap: whole(1, 10_000, 'validation.staff.planMonthlyCap').nullable(),
  /** Profiles the plan can hold in the shortlist; null means no limit. */
  shortlistLimit: whole(1, 1000, 'validation.staff.planShortlist').nullable(),
  /** Boosts that come with one term. */
  includedBoosts: whole(0, 20, 'validation.staff.planBoosts'),
};

export const planCreateSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z][a-z0-9_]{2,39}$/, 'validation.staff.planId'),
    ...planFields,
    description: planFields.description.default(null),
    sortOrder: planFields.sortOrder.default(0),
    monthlyRequestCap: planFields.monthlyRequestCap.default(null),
    shortlistLimit: planFields.shortlistLimit.default(null),
    includedBoosts: planFields.includedBoosts.default(0),
    prices: z
      .object({ LKR: amountMinor.nullable().default(null), USD: amountMinor.nullable().default(null) })
      .strict()
      .refine((p) => p.LKR !== null || p.USD !== null, 'validation.staff.planPrice'),
  })
  .strict();

export const planUpdateSchema = z
  .object({ ...planFields, active: z.boolean() })
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'validation.staff.planChange');

/** A new price replaces the current one from now; quotes already given keep theirs. `null` stops selling. */
export const priceChangeSchema = z
  .object({ currency: z.enum(CURRENCIES, { error: 'validation.staff.currency' }), amountMinor: amountMinor.nullable() })
  .strict();

/** The owner's own payment details, shown to members at the payment step (never invented: section 9). */
export const paymentSettingSchema = z
  .object({
    enabled: z.boolean(),
    instructions: z.string().trim().max(1500).nullable(),
    /** PayPal: the owner ticked that the account's terms and receiving route are checked, and says how. */
    accountConfirmed: z.object({ note: text(5, 300, 'validation.staff.paypalNote') }).strict().optional(),
  })
  .strict()
  .refine((s) => !s.enabled || (s.instructions !== null && s.instructions.length >= 10), {
    path: ['instructions'],
    message: 'validation.staff.paymentInstructions',
  });

// --- Owner: payment decisions ----------------------------------------------------------------------------

export const approvePaymentSchema = z.object({ settlementRef, ownerNote: optionalNote }).strict();
/** The reason is shown to the payer, so they know what to correct. */
export const rejectPaymentSchema = z
  .object({ reason: text(5, 500, 'validation.staff.rejectReason'), ownerNote: optionalNote })
  .strict();
export const holdPaymentSchema = z
  .object({ message: text(5, 500, 'validation.staff.holdMessage'), ownerNote: optionalNote })
  .strict();
export const refundPaymentSchema = z
  .object({
    reason: z.enum(REFUND_REASONS, { error: 'validation.staff.refundReason' }),
    consequence: z.enum(REFUND_CONSEQUENCES, { error: 'validation.staff.refundConsequence' }),
    /** Needed when the payment was never approved: the statement line of the money being returned. */
    settlementRef: settlementRef.optional(),
    message: z.string().trim().max(500).optional(),
    ownerNote: optionalNote,
  })
  .strict();
export const ownerNoteSchema = z.object({ ownerNote: z.string().trim().max(1000) }).strict();
export const settlementCorrectionSchema = z
  .object({ settlementRef, reason: text(5, 500, 'validation.staff.correctionReason') })
  .strict();
export const grantPlanSchema = z
  .object({
    planId: z.string().min(1, 'validation.choosePlan'),
    /** Omitted: the plan's own length from now. */
    days: whole(1, 400, 'validation.staff.grantDays').optional(),
    reason: text(5, 500, 'validation.staff.planReason'),
  })
  .strict();
export const revokePlanSchema = z.object({ reason: text(5, 500, 'validation.staff.planReason') }).strict();
