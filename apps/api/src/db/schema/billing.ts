/**
 * Plans, prices, manual payments and plan access (§2, §3, §9). The owner manages the plans.
 * Money is stored in minor units with its currency. Prices are versioned rows, never edited:
 * a change closes the current version and inserts a new one, so payments keep their quote.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  BOOST_SOURCES,
  CURRENCIES,
  ENTITLEMENT_KINDS,
  PAYMENT_CHANNELS,
  PAYMENT_PRODUCTS,
  OWNERSHIP_REASONS,
  OWNERSHIP_STATUSES,
  PAYMENT_STATUSES,
  PROMOTION_END_REASONS,
  PROMOTION_KINDS,
  PLAN_TIERS,
  REFUND_REASONS,
  RESIDENCE_BANDS,
  type MoneyAmount,
} from '@fh/shared';
import { user } from './auth.ts';
import { at, createdAt, updatedAt } from './columns.ts';
import { profile } from './members.ts';

export const planTier = pgEnum('plan_tier', PLAN_TIERS);
export const residenceBand = pgEnum('residence_band', RESIDENCE_BANDS);
export const currency = pgEnum('currency', CURRENCIES);
export const paymentChannel = pgEnum('payment_channel', PAYMENT_CHANNELS);
export const paymentStatus = pgEnum('payment_status', PAYMENT_STATUSES);
export const refundReason = pgEnum('refund_reason', REFUND_REASONS);
export const entitlementKind = pgEnum('entitlement_kind', ENTITLEMENT_KINDS);
export const paymentProduct = pgEnum('payment_product', PAYMENT_PRODUCTS);
export const promotionKind = pgEnum('promotion_kind', PROMOTION_KINDS);
export const boostSource = pgEnum('boost_source', BOOST_SOURCES);
export const promotionEndReason = pgEnum('promotion_end_reason', PROMOTION_END_REASONS);
export const ownershipReason = pgEnum('ownership_reason', OWNERSHIP_REASONS);
export const ownershipStatus = pgEnum('ownership_status', OWNERSHIP_STATUSES);

export const plan = pgTable(
  'plan',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description'),
    tier: planTier('tier').notNull(),
    /**
     * Owner decision (29 Oct 2026): a higher level is an upgrade (starts on approval), the same level
     * renews in the last 7 days and starts when the current term ends, and a lower level is blocked while a plan is active.
     */
    level: smallint('level').notNull(),
    sortOrder: smallint('sort_order').notNull().default(0),
    /** Pricing v1.1 (24 Dec 2026): the length in exact 24-hour days, never calendar months. */
    termDays: smallint('term_days').notNull(),
    /** §2: Starter 5/day and 30/month; Premium fair-use 30/day. */
    dailyRequestCap: smallint('daily_request_cap').notNull(),
    monthlyRequestCap: smallint('monthly_request_cap'),
    /** Profiles the plan can hold in the shortlist; null means no limit. */
    shortlistLimit: smallint('shortlist_limit'),
    /** Boosts that come with one term of the plan. */
    includedBoosts: smallint('included_boosts').notNull().default(0),
    /** Retired plans are no longer sold; a plan that was ever bought is retired, never deleted. */
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('plan_term_days_range', sql`${t.termDays} between 1 and 730`),
    check('plan_shortlist_limit_range', sql`${t.shortlistLimit} between 1 and 1000`),
    check('plan_included_boosts_range', sql`${t.includedBoosts} between 0 and 20`),
    check('plan_caps_positive', sql`${t.dailyRequestCap} > 0 and (${t.monthlyRequestCap} is null or ${t.monthlyRequestCap} > 0)`),
    check('plan_name_length', sql`char_length(${t.name}) between 2 and 40`),
    check('plan_level_range', sql`${t.level} between 1 and 99`),
  ],
);

export const priceVersion = pgTable(
  'price_version',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    planId: text('plan_id')
      .notNull()
      .references(() => plan.id, { onDelete: 'restrict' }),
    residenceBand: residenceBand('residence_band').notNull(),
    currency: currency('currency').notNull(),
    amountMinor: integer('amount_minor').notNull(),
    effectiveFrom: at('effective_from').notNull().defaultNow(),
    effectiveTo: at('effective_to'),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('price_version_current_idx').on(t.planId, t.residenceBand).where(sql`${t.effectiveTo} is null`),
    check('price_version_amount_positive', sql`${t.amountMinor} > 0`),
    check(
      'price_version_band_currency',
      sql`(${t.residenceBand} = 'local' and ${t.currency} = 'LKR') or (${t.residenceBand} = 'diaspora' and ${t.currency} = 'USD')`,
    ),
    check('price_version_dates', sql`${t.effectiveTo} is null or ${t.effectiveTo} > ${t.effectiveFrom}`),
  ],
);

/**
 * A member's manual payment for one profile (§9). Only the owner approves; the matched bank
 * or Wise statement line (`settlement_ref`) can be used once, so a transfer never activates twice.
 */
export const paymentSubmission = pgTable(
  'payment_submission',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    profileId: uuid('profile_id').references(() => profile.id, { onDelete: 'set null' }),
    payerUserId: text('payer_user_id').references(() => user.id, { onDelete: 'set null' }),
    /** What it buys (owner, 2 Dec 2026): a plan has a plan and its price version; a Boost or ownership fee has neither. */
    product: paymentProduct('product').notNull().default('plan'),
    priceVersionId: uuid('price_version_id').references(() => priceVersion.id, { onDelete: 'restrict' }),
    /** The Boost or ownership price it was quoted; empty on payments started before pricing v1.1. */
    productPriceVersionId: uuid('product_price_version_id').references(() => productPriceVersion.id, { onDelete: 'restrict' }),
    planId: text('plan_id').references(() => plan.id, { onDelete: 'restrict' }),
    /** A Boost's length as quoted, in hours. */
    durationHours: smallint('duration_hours'),
    currency: currency('currency').notNull(),
    amountMinor: integer('amount_minor').notNull(),
    /** §9: unique reference the member includes in the transfer. */
    reference: text('reference').notNull().unique(),
    channel: paymentChannel('channel').notNull(),
    declaredResidenceCountry: varchar('declared_residence_country', { length: 2 }),
    /** The quote as the member saw it, so later plan edits never change what they paid for. */
    planName: text('plan_name'),
    planLevel: smallint('plan_level'),
    /** Only payments quoted before pricing v1.1: they keep the calendar months they were sold. */
    termMonths: smallint('term_months'),
    termDays: smallint('term_days'),
    dailyRequestCap: smallint('daily_request_cap'),
    monthlyRequestCap: smallint('monthly_request_cap'),
    /** Null means no limit, which is also what every plan sold before pricing v1.1 had. */
    shortlistLimit: smallint('shortlist_limit'),
    includedBoosts: smallint('included_boosts').notNull().default(0),
    /** new | upgrade | renewal, when the payment was started; approval checks again. */
    changeKind: text('change_kind'),
    /** Days the member confirmed losing by upgrading: the current plan's and a waiting renewal's. */
    lostDaysAck: smallint('lost_days_ack'),
    /** Their value as shown then: price paid × time left ÷ term, per currency (pricing v1.1). */
    lostValueAck: jsonb('lost_value_ack').$type<MoneyAmount[]>(),
    /** §9: the refund terms version the member confirmed. */
    refundTermsVersion: text('refund_terms_version'),
    /** Latest receipt (every receipt is kept in payment_proof). */
    proofKey: text('proof_key'),
    /** First receipt: a renewal's receipt sent before the plan ended keeps access for up to 72 hours. */
    proofSubmittedAt: at('proof_submitted_at'),
    status: paymentStatus('status').notNull().default('awaiting_proof'),
    /** The matched statement line (bank, Wise or PayPal transaction): usable once across all payments. */
    settlementRef: text('settlement_ref').unique(),
    reviewedByUserId: text('reviewed_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    reviewedAt: at('reviewed_at'),
    /** Shown to the payer: why it was rejected, or what the owner needs. */
    decisionNote: text('decision_note'),
    /** The owner's own note; never shown to members. */
    ownerNote: text('owner_note'),
    refundReason: refundReason('refund_reason'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('payment_submission_profile_idx').on(t.profileId),
    index('payment_submission_status_idx').on(t.status),
    /** One open payment per profile and product, so a transfer can only be meant for one of them. */
    uniqueIndex('payment_submission_one_open_idx')
      .on(t.profileId, t.product)
      .where(sql`${t.status} in ('awaiting_proof', 'pending_review', 'held')`),
    check(
      'payment_submission_product_fields',
      sql`(${t.product} = 'plan') = (${t.planId} is not null and ${t.priceVersionId} is not null)
          and (${t.product} = 'boost') = (${t.durationHours} is not null)`,
    ),
    check('payment_submission_one_price', sql`${t.priceVersionId} is null or ${t.productPriceVersionId} is null`),
    check('payment_submission_amount_positive', sql`${t.amountMinor} > 0`),
    check('payment_submission_proof_before_review', sql`${t.status} <> 'pending_review' or ${t.proofKey} is not null`),
    check(
      'payment_submission_approval_evidence',
      sql`${t.status} not in ('approved', 'refunded') or (${t.settlementRef} is not null and ${t.reviewedAt} is not null)`,
    ),
    check('payment_submission_refund_reason', sql`(${t.status} = 'refunded') = (${t.refundReason} is not null)`),
  ],
);

/** Every receipt a payer uploaded (spec 9.3: resubmission keeps the earlier evidence). Private bucket. */
export const paymentProof = pgTable(
  'payment_proof',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => paymentSubmission.id, { onDelete: 'cascade' }),
    objectKey: text('object_key').notNull(),
    uploadedByUserId: text('uploaded_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    uploadedAt: at('uploaded_at').notNull().defaultNow(),
  },
  (t) => [index('payment_proof_payment_idx').on(t.paymentId)],
);

/**
 * The owner's real payment details per channel (§9: never invented). Members see a channel only once
 * the owner has entered its details and switched it on.
 */
export const paymentChannelSetting = pgTable(
  'payment_channel_setting',
  {
    channel: paymentChannel('channel').primaryKey(),
    enabled: boolean('enabled').notNull().default(false),
    instructions: text('instructions'),
    /** PayPal only (pricing v1.1): the owner has checked the account's terms and the route money arrives by. */
    accountConfirmedAt: at('account_confirmed_at'),
    accountConfirmedByUserId: text('account_confirmed_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    accountConfirmedNote: text('account_confirmed_note'),
    updatedByUserId: text('updated_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    updatedAt: at('updated_at'),
  },
  (t) => [
    check('payment_channel_setting_ready', sql`not ${t.enabled} or char_length(${t.instructions}) >= 10`),
    check('payment_channel_setting_paypal', sql`not ${t.enabled} or ${t.channel} <> 'paypal' or ${t.accountConfirmedAt} is not null`),
    check('payment_channel_setting_length', sql`char_length(${t.instructions}) <= 1500`),
  ],
);

/**
 * Append-only plan history per profile (spec 12.1). app.plan_terms reads it (pricing v1.1): a grant or replacement starts
 * afresh, a renewal adds a term after the current one, a refund removes the term its payment bought, and a revoke or
 * forfeit ends everything. app.current_plan_term says which term applies now. One term per approved payment.
 */
export const entitlementEvent = pgTable(
  'entitlement_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
    profileId: uuid('profile_id').references(() => profile.id, { onDelete: 'set null' }),
    kind: entitlementKind('kind').notNull(),
    planId: text('plan_id').references(() => plan.id, { onDelete: 'restrict' }),
    paymentSubmissionId: uuid('payment_submission_id').references(() => paymentSubmission.id, {
      onDelete: 'set null',
    }),
    startsAt: at('starts_at'),
    endsAt: at('ends_at'),
    dailyRequestCap: smallint('daily_request_cap'),
    monthlyRequestCap: smallint('monthly_request_cap'),
    /** As bought: null means no limit (every plan started before pricing v1.1). */
    shortlistLimit: smallint('shortlist_limit'),
    includedBoosts: smallint('included_boosts').notNull().default(0),
    /** The same term with new dates (a suspension was lifted, or the term before it was refunded). */
    moved: boolean('moved').notNull().default(false),
    /** On a moved term: the event that first gave it, so its included Boosts are counted once. */
    movedFromId: uuid('moved_from_id').references((): AnyPgColumn => entitlementEvent.id, { onDelete: 'restrict' }),
    actorUserId: text('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
    reason: text('reason'),
    createdAt: createdAt(),
  },
  (t) => [
    index('entitlement_event_profile_idx').on(t.profileId, t.seq),
    uniqueIndex('entitlement_event_one_grant_per_payment_idx')
      .on(t.paymentSubmissionId)
      .where(sql`${t.startsAt} is not null and not ${t.moved}`),
    check(
      'entitlement_event_grant_period',
      sql`${t.kind} in ('forfeit', 'refund', 'revoke') or (${t.planId} is not null and ${t.startsAt} is not null and ${t.endsAt} > ${t.startsAt})`,
    ),
  ],
);

/**
 * The owner's prices for a Boost, with its length, per currency. Versions, as for plans (pricing v1.1): a change closes
 * the current one and adds a new one, and each payment points at the one it was quoted. The ownership fee's are all closed.
 */
export const productPriceVersion = pgTable(
  'product_price_version',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    product: paymentProduct('product').notNull(),
    currency: currency('currency').notNull(),
    amountMinor: integer('amount_minor').notNull(),
    durationHours: smallint('duration_hours'),
    effectiveFrom: at('effective_from').notNull().defaultNow(),
    effectiveTo: at('effective_to'),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('product_price_version_current_idx').on(t.product, t.currency).where(sql`${t.effectiveTo} is null`),
    check('product_price_version_not_plan', sql`${t.product} <> 'plan'`),
    check('product_price_version_amount', sql`${t.amountMinor} > 0`),
    check(
      'product_price_version_duration',
      sql`(${t.product} = 'boost') = (${t.durationHours} is not null and ${t.durationHours} between 1 and 720)`,
    ),
    check('product_price_version_dates', sql`${t.effectiveTo} is null or ${t.effectiveTo} > ${t.effectiveFrom}`),
  ],
);

/**
 * When a profile is lifted in Discover (owner, 2 Dec 2026): a Boost, or Featured, chosen by the owner for 7 days. A Boost
 * comes from its approved payment, or from the plan term that includes it, when the member starts it (pricing v1.1). One
 * may run and one wait. The owner may end one early.
 */
export const profilePromotion = pgTable(
  'profile_promotion',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profile.id, { onDelete: 'cascade' }),
    kind: promotionKind('kind').notNull(),
    startsAt: at('starts_at').notNull(),
    endsAt: at('ends_at').notNull(),
    paymentSubmissionId: uuid('payment_submission_id')
      .unique()
      .references(() => paymentSubmission.id, { onDelete: 'set null' }),
    source: boostSource('source'),
    /** An included Boost's plan term, by the event that first gave it. */
    entitlementEventId: uuid('entitlement_event_id').references(() => entitlementEvent.id, { onDelete: 'restrict' }),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    endedAt: at('ended_at'),
    endReason: promotionEndReason('end_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    index('profile_promotion_live_idx').on(t.kind, t.endsAt),
    index('profile_promotion_profile_idx').on(t.profileId),
    check('profile_promotion_period', sql`${t.endsAt} > ${t.startsAt}`),
    check(
      'profile_promotion_source',
      sql`(${t.kind} = 'boost') = (${t.source} is not null)
          and (${t.source} is not distinct from 'paid') = (${t.paymentSubmissionId} is not null)
          and (${t.source} is not distinct from 'included') = (${t.entitlementEventId} is not null)`,
    ),
    check('profile_promotion_end_reason', sql`${t.endReason} is null or ${t.endedAt} is not null`),
  ],
);

/**
 * A candidate's request to own their profile (owner, 2 Dec 2026): opened when they remove the manager, or when they ask
 * after withdrawing consent. It is approved, for free, once the candidate's checks are (pricing v1.1); requests from
 * before that can point to the fee paid for them. One open request per profile.
 */
export const ownershipRequest = pgTable(
  'ownership_request',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profile.id, { onDelete: 'cascade' }),
    candidateUserId: text('candidate_user_id').references(() => user.id, { onDelete: 'set null' }),
    reason: ownershipReason('reason').notNull(),
    status: ownershipStatus('status').notNull().default('open'),
    paymentSubmissionId: uuid('payment_submission_id')
      .unique()
      .references(() => paymentSubmission.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    decidedAt: at('decided_at'),
  },
  (t) => [
    uniqueIndex('ownership_request_one_open_idx').on(t.profileId).where(sql`${t.status} = 'open'`),
    check('ownership_request_decided', sql`(${t.status} = 'open') = (${t.decidedAt} is null)`),
  ],
);
