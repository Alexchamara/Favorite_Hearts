/**
 * Plan and payment views shared by the member, owner and public routes (OWNER-DECISIONS sections 2, 3, 9).
 * Reads go through row-level security as the request's actor: members see their own payments only.
 */
import { asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  type CurrentPlan,
  type EntitlementView,
  type PaymentView,
  type PlanChange,
  type PlanView,
  type WaitingRenewal,
} from '@fh/shared';
import { entitlementEvent, paymentChannelSetting, paymentProof, paymentSubmission, plan, priceVersion } from '../db/schema/billing.ts';
import { isoDate, type Tx } from '../http.ts';
import { rows } from './profile-view.ts';

type PlanRow = typeof plan.$inferSelect;
type PriceRow = typeof priceVersion.$inferSelect;
type PaymentRow = typeof paymentSubmission.$inferSelect;

export function planView(row: PlanRow, prices: PriceRow[]): PlanView {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    tier: row.tier,
    level: row.level,
    termDays: row.termDays,
    dailyRequestCap: row.dailyRequestCap,
    monthlyRequestCap: row.monthlyRequestCap,
    shortlistLimit: row.shortlistLimit,
    includedBoosts: row.includedBoosts,
    prices: prices
      .filter((p) => p.planId === row.id && p.effectiveTo === null)
      .sort((a, b) => a.currency.localeCompare(b.currency))
      .map((p) => ({ currency: p.currency, amountMinor: p.amountMinor, priceVersionId: p.id })),
  };
}

/** The catalogue in the owner's order: position, then level and length. */
export async function planRows(tx: Tx, activeOnly: boolean): Promise<{ plans: PlanRow[]; prices: PriceRow[] }> {
  const plans = await tx
    .select()
    .from(plan)
    .where(activeOnly ? eq(plan.active, true) : undefined)
    .orderBy(asc(plan.sortOrder), asc(plan.level), asc(plan.termDays), asc(plan.name));
  const prices = await tx.select().from(priceVersion).where(activeOnly ? isNull(priceVersion.effectiveTo) : undefined);
  return { plans, prices };
}

const changeView = (change: PlanChange): PlanChange => ({
  ...change,
  renewalOpensAt: isoDate(change.renewalOpensAt),
  startsAt: isoDate(change.startsAt),
});

/** What buying the plan would do now; with `payment`, what approving that payment would do now (the owner's check). */
export async function planChange(tx: Tx, profileId: string, planId: string, payment: string | null = null): Promise<PlanChange> {
  const [row] = rows<{ change: PlanChange }>(
    await tx.execute(sql`select app.plan_change(${profileId}, ${planId}, ${payment !== null}, ${payment}::uuid) as change`),
  );
  return changeView(row!.change);
}

type PlanState = {
  active: boolean;
  planId: string | null;
  planName: string | null;
  level: number | null;
  startsAt: string;
  endsAt: string;
  inGrace: boolean;
  graceEndsAt: string | null;
  dailyCap: number | null;
  monthlyCap: number | null;
  /** Where the current 30-day block of the monthly limit starts. */
  blockStart: string;
  renewal: WaitingRenewal | null;
};

/**
 * Which plan applies now (app.plan_state): the term in force, including the 72 hours a renewal receipt can add, and a
 * renewal that waits. Not active: the plan that ran out last. Null: never had one, or it was ended early.
 */
export async function planState(tx: Tx, profileId: string): Promise<PlanState | null> {
  const [row] = rows<{ state: PlanState | null }>(await tx.execute(sql`select app.plan_state(${profileId}) as state`));
  const state = row?.state;
  if (!state) return null;
  return {
    ...state,
    startsAt: isoDate(state.startsAt),
    endsAt: isoDate(state.endsAt),
    graceEndsAt: isoDate(state.graceEndsAt),
    renewal: state.renewal && { ...state.renewal, startsAt: isoDate(state.renewal.startsAt), endsAt: isoDate(state.renewal.endsAt) },
  };
}

export async function currentPlan(tx: Tx, profileId: string): Promise<CurrentPlan | null> {
  const state = await planState(tx, profileId);
  if (!state?.active) return null;
  const { planId, planName, level, startsAt, endsAt, inGrace, graceEndsAt, renewal } = state;
  return { planId, planName, level, startsAt, endsAt, inGrace, graceEndsAt, renewal };
}

const OPEN = new Set<PaymentRow['status']>(['awaiting_proof', 'pending_review', 'held']);

/** Payments with their receipt counts and, while open, the owner's details for their channel. */
export async function paymentViews(tx: Tx, payments: PaymentRow[]): Promise<PaymentView[]> {
  if (payments.length === 0) return [];
  const ids = payments.map((p) => p.id);
  const counts = await tx
    .select({ paymentId: paymentProof.paymentId, count: sql<number>`count(*)::int` })
    .from(paymentProof)
    .where(inArray(paymentProof.paymentId, ids))
    .groupBy(paymentProof.paymentId);
  const rejected = payments.filter((p) => p.status === 'rejected');
  const again = new Set(
    rejected.length === 0
      ? []
      : rows<{ id: string }>(
          await tx.execute(sql`
            select s.id from payment_submission s
            where s.id in (${sql.join(rejected.map((p) => sql`${p.id}::uuid`), sql`, `)}) and app.can_resubmit_payment(s.id)`),
        ).map((row) => row.id),
  );
  const settings = await tx.select().from(paymentChannelSetting).where(eq(paymentChannelSetting.enabled, true));
  return payments.map((p) => ({
    id: p.id,
    profileId: p.profileId,
    product: p.product,
    durationHours: p.durationHours,
    reference: p.reference,
    status: p.status,
    planId: p.planId,
    planName: p.planName,
    termDays: p.termDays,
    currency: p.currency,
    amountMinor: p.amountMinor,
    channel: p.channel,
    residenceCountry: p.declaredResidenceCountry,
    changeKind: p.changeKind,
    lostDays: p.lostDaysAck,
    lostValues: p.lostValueAck ?? [],
    // Once approved, an earlier "we need a clearer receipt" or rejection no longer applies.
    message: p.status === 'approved' ? null : p.decisionNote,
    refundReason: p.refundReason,
    proofCount: counts.find((c) => c.paymentId === p.id)?.count ?? 0,
    createdAt: p.createdAt,
    proofSubmittedAt: p.proofSubmittedAt,
    reviewedAt: p.reviewedAt,
    canResubmit: again.has(p.id),
    instructions: OPEN.has(p.status) || again.has(p.id) ? (settings.find((s) => s.channel === p.channel)?.instructions ?? null) : null,
  }));
}

export async function entitlementHistory(tx: Tx, profileId: string): Promise<EntitlementView[]> {
  const events = await tx
    .select()
    .from(entitlementEvent)
    .where(eq(entitlementEvent.profileId, profileId))
    .orderBy(sql`${entitlementEvent.seq} desc`)
    .limit(100);
  return events.map((e) => ({
    id: e.id,
    kind: e.kind,
    planId: e.planId,
    paymentId: e.paymentSubmissionId,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    reason: e.reason,
    createdAt: e.createdAt,
  }));
}
