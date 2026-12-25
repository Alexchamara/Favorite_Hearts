/**
 * Plans and manual payments for members (OWNER-DECISIONS sections 2, 3 and 9): the catalogue, what each plan
 * would do for a profile now, starting a payment (unique reference and the owner's own account details), adding
 * receipt images, and cancelling before a receipt. Only the owner approves (routes/owner.ts), and the database
 * checks every rule again (drizzle/0009_payment_rules.sql).
 */
import { and, asc, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  CHANNEL_CURRENCY,
  MAX_PAYMENT_PROOFS,
  PAYMENT_CHANNELS,
  REFUND_TERMS_VERSION,
  declareResidenceSchema,
  residenceChangeSchema,
  startBoostSchema,
  startIncludedBoostSchema,
  startPaymentSchema,
  type BillingOverview,
  type BoostOverview,
  type IncludedBoosts,
  type OwnershipOverview,
  type PaymentView,
  type PromotionView,
  type ResidenceView,
} from '@fh/shared';
import { memberAccount } from '../db/schema/members.ts';
import { ownershipRequest, paymentChannelSetting, paymentSubmission, productPriceVersion, profilePromotion } from '../db/schema/billing.ts';
import { fail, parse, readJson, withActor, type AppEnv, type Tx } from '../http.ts';
import { currentPlan, paymentViews, planChange, planRows, planView } from '../lib/billing-view.ts';
import { operatedProfile, rows } from '../lib/profile-view.ts';
import { requireMember } from '../middleware/session.ts';
import { InvalidImageError, processReceipt } from '../storage/images.ts';
import { newObjectKey } from '../storage/storage.ts';

const idParam = (value: string | undefined) => parse(z.uuid({ error: 'api.notFound' }), value);

const residenceView = (account: typeof memberAccount.$inferSelect | undefined): ResidenceView | null =>
  account?.residenceCountry && account.residenceStatus
    ? {
        country: account.residenceCountry,
        status: account.residenceStatus,
        requestedCountry: account.residenceRequestedCountry,
        requestedAt: account.residenceRequestedAt,
        declineReason: account.residenceDeclineReason,
      }
    : null;

/** Public: the plans on sale with their current prices (the pricing page reads the same values). */
export const plans = new Hono<AppEnv>();

plans.get('/', async (c) => {
  const catalogue = await withActor(c, async (tx) => {
    const { plans: list, prices } = await planRows(tx, true);
    return list.map((p) => planView(p, prices)).filter((p) => p.prices.length > 0);
  });
  return c.json({ plans: catalogue });
});

/** Mounted under /profiles, whose requireMember guard covers these routes. */
export const profileBilling = new Hono<AppEnv>();

profileBilling.get('/:id/billing', async (c) => {
  const id = idParam(c.req.param('id'));
  const userId = c.var.user!.id;
  const overview = await withActor(c, async (tx): Promise<BillingOverview> => {
    await operatedProfile(tx, id);
    const { plans: list, prices } = await planRows(tx, true);
    const options = [];
    for (const row of list) {
      const view = planView(row, prices);
      if (view.prices.length > 0) options.push({ ...view, change: await planChange(tx, id, row.id) });
    }
    const mine = await tx
      .select()
      .from(paymentSubmission)
      .where(and(eq(paymentSubmission.profileId, id), eq(paymentSubmission.payerUserId, userId)))
      .orderBy(desc(paymentSubmission.createdAt))
      .limit(50);
    const history = await paymentViews(tx, mine);
    // Row-level security shows members only the channels the owner has switched on.
    const enabled = await tx.select({ channel: paymentChannelSetting.channel }).from(paymentChannelSetting);
    const [account] = await tx
      .select()
      .from(memberAccount)
      .where(eq(memberAccount.userId, userId));
    const open = (product: string) => history.find((p) => p.product === product && OPEN_STATUSES.includes(p.status)) ?? null;
    return {
      profileId: id,
      current: await currentPlan(tx, id),
      openPayment: open('plan'),
      options,
      channels: PAYMENT_CHANNELS.map((channel) => ({
        channel,
        currency: CHANNEL_CURRENCY[channel],
        available: enabled.some((s) => s.channel === channel),
      })),
      history,
      residence: residenceView(account),
      refundTermsVersion: REFUND_TERMS_VERSION,
      boost: await boostOverview(tx, id, open('boost')),
      ownership: await ownershipOverview(tx, id, open('ownership')),
    };
  });
  return c.json(overview);
});

const OPEN_STATUSES: string[] = ['awaiting_proof', 'pending_review', 'held'];

/** A product's prices on sale now (closed versions are history). */
const productPrices = (tx: Tx, product: 'boost' | 'ownership') =>
  tx
    .select()
    .from(productPriceVersion)
    .where(and(eq(productPriceVersion.product, product), isNull(productPriceVersion.effectiveTo)))
    .orderBy(asc(productPriceVersion.currency));

/** The Boost card (owner, 2 Dec 2026): price, whether it can be bought, what runs and waits, what the plan includes, and what is being paid. */
async function boostOverview(tx: Tx, id: string, openPayment: BoostOverview['openPayment']): Promise<BoostOverview> {
  const prices = await productPrices(tx, 'boost');
  const [state] = rows<{ blocked: BoostOverview['blocked']; included: (IncludedBoosts & { termId: string }) | null }>(
    await tx.execute(sql`select app.boost_sale_blocked(${id}) as blocked, app.included_boosts(${id}) as included`),
  );
  const included = state?.included;
  const promotions = await tx
    .select()
    .from(profilePromotion)
    .where(and(eq(profilePromotion.profileId, id), eq(profilePromotion.kind, 'boost'), isNull(profilePromotion.endedAt), gt(profilePromotion.endsAt, new Date())))
    .orderBy(asc(profilePromotion.startsAt));
  return {
    prices: prices.map((p) => ({ currency: p.currency, amountMinor: p.amountMinor, durationHours: p.durationHours ?? 0 })),
    blocked: state?.blocked ?? null,
    included: included ? { total: included.total, left: included.left, useBy: included.useBy, startsAt: included.startsAt, blocked: included.blocked } : null,
    promotions: promotions.map((p) => ({ id: p.id, kind: p.kind, source: p.source, startsAt: p.startsAt.toISOString(), endsAt: p.endsAt.toISOString() })),
    openPayment,
  };
}

/** The candidate's open ownership request and the fee to pay for it (row-level security: the candidate and staff). */
async function ownershipOverview(tx: Tx, id: string, openPayment: OwnershipOverview['openPayment']): Promise<OwnershipOverview | null> {
  const [request] = await tx
    .select()
    .from(ownershipRequest)
    .where(and(eq(ownershipRequest.profileId, id), eq(ownershipRequest.status, 'open')));
  if (!request) return null;
  const prices = await productPrices(tx, 'ownership');
  return {
    requestId: request.id,
    reason: request.reason,
    requestedAt: request.createdAt.toISOString(),
    prices: prices.map((p) => ({ currency: p.currency, amountMinor: p.amountMinor })),
    openPayment,
  };
}

/** Starts paying the ownership fee for the candidate's open request; repeating returns the open payment. */
profileBilling.post('/:id/ownership-payments', async (c) => {
  const id = idParam(c.req.param('id'));
  const input = parse(startBoostSchema, await readJson(c));
  const payment = await withActor(c, async (tx) => {
    await operatedProfile(tx, id);
    const [row] = rows<{ id: string }>(
      await tx.execute(sql`
        select app.start_product_payment(${id}, 'ownership'::payment_product, ${input.channel}::payment_channel, ${REFUND_TERMS_VERSION}) as id`),
    );
    return ownPayment(tx, row!.id);
  });
  return c.json(payment, 201);
});

/** Starts paying for a Boost; repeating the same choice returns the open payment. */
profileBilling.post('/:id/boosts', async (c) => {
  const id = idParam(c.req.param('id'));
  const input = parse(startBoostSchema, await readJson(c));
  const payment = await withActor(c, async (tx) => {
    await operatedProfile(tx, id);
    const [row] = rows<{ id: string }>(
      await tx.execute(sql`
        select app.start_product_payment(${id}, 'boost'::payment_product, ${input.channel}::payment_channel, ${REFUND_TERMS_VERSION}) as id`),
    );
    return ownPayment(tx, row!.id);
  });
  return c.json(payment, 201);
});

/** Starts a Boost the plan includes: now, or when the one that runs ends (pricing v1.1). */
profileBilling.post('/:id/boosts/included', async (c) => {
  const id = idParam(c.req.param('id'));
  const input = parse(startIncludedBoostSchema, await readJson(c));
  const started = await withActor(c, async (tx): Promise<PromotionView> => {
    await operatedProfile(tx, id);
    const [row] = rows<{ id: string }>(await tx.execute(sql`select app.start_included_boost(${id}, ${input.left}::integer) as id`));
    const [p] = await tx.select().from(profilePromotion).where(eq(profilePromotion.id, row!.id));
    return { id: p!.id, kind: p!.kind, source: p!.source, startsAt: p!.startsAt.toISOString(), endsAt: p!.endsAt.toISOString() };
  });
  return c.json(started, 201);
});

/** Starts a payment, or returns the open one when the same choice is repeated (double clicks are harmless). */
profileBilling.post('/:id/payments', async (c) => {
  const id = idParam(c.req.param('id'));
  const input = parse(startPaymentSchema, await readJson(c));
  const payment = await withActor(c, async (tx) => {
    await operatedProfile(tx, id);
    // A page left open can show fewer days than an upgrade would lose by now (a renewal was approved since).
    if (input.confirmLostDays && input.lostDaysShown !== undefined) {
      const change = await planChange(tx, id, input.planId);
      if (change.lostDays > input.lostDaysShown) fail(409, 'LOST_DAYS_CHANGED', 'api.rule.lostDaysChanged');
    }
    const [row] = rows<{ id: string }>(
      await tx.execute(sql`
        select app.start_payment(${id}, ${input.planId}, ${input.channel}::payment_channel,
          ${REFUND_TERMS_VERSION}, ${input.confirmLostDays ?? false}) as id`),
    );
    return ownPayment(tx, row!.id);
  });
  return c.json(payment, 201);
});

async function ownPayment(tx: Tx, id: string): Promise<PaymentView> {
  // Row-level security: the payer (and the owner) only.
  const [row] = await tx.select().from(paymentSubmission).where(eq(paymentSubmission.id, id));
  if (!row) fail(404, 'NOT_FOUND', 'api.payment.notFound');
  return (await paymentViews(tx, [row]))[0]!;
}

/** The payer's country of residence: declared once here, unless it was at registration. The owner confirms it (routes/owner.ts). */
export const residence = new Hono<AppEnv>().use(requireMember);

residence.put('/', async (c) => {
  const { country } = parse(declareResidenceSchema, await readJson(c));
  return c.json(await withActor(c, async (tx) => {
    await tx.execute(sql`select app.declare_residence(${country})`);
    return ownResidence(tx, c.var.user!.id);
  }));
});

/** Another country is only ever asked for: the stored one stays until the owner decides. */
residence.post('/change', async (c) => {
  const { country, reason } = parse(residenceChangeSchema, await readJson(c));
  return c.json(await withActor(c, async (tx) => {
    await tx.execute(sql`select app.request_residence_change(${country}, ${reason})`);
    return ownResidence(tx, c.var.user!.id);
  }), 201);
});

async function ownResidence(tx: Tx, userId: string): Promise<ResidenceView | null> {
  const [account] = await tx.select().from(memberAccount).where(eq(memberAccount.userId, userId));
  return residenceView(account);
}

export const payments = new Hono<AppEnv>().use(requireMember);

payments.get('/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  return c.json(await withActor(c, (tx) => ownPayment(tx, id)));
});

/** A receipt image (photo or screenshot; no PDF): re-encoded, kept in the private bucket, never shown to other members. */
payments.post('/:id/proof', async (c) => {
  const id = idParam(c.req.param('id'));
  const { storage } = c.var.deps;
  const form = await c.req.parseBody().catch(() => fail(400, 'BAD_FORM', 'api.upload.receiptForm'));
  const file = form.file;
  if (!(file instanceof File)) fail(400, 'VALIDATION', 'api.payment.chooseReceipt', { file: 'validation.required' });

  // Friendly answers before the upload; app.attach_payment_proof checks all of it again.
  await withActor(c, async (tx) => {
    const payment = await ownPayment(tx, id);
    if (!OPEN_STATUSES.includes(payment.status) && !payment.canResubmit) {
      fail(409, 'PAYMENT_CLOSED', 'api.payment.closed');
    }
    if (payment.proofCount >= MAX_PAYMENT_PROOFS) {
      fail(409, 'PROOF_LIMIT', 'api.payment.proofLimit');
    }
  });
  if (!storage.configured) fail(503, 'STORAGE_UNAVAILABLE', 'api.payment.uploadUnavailable');

  let image: Buffer;
  try {
    image = (await processReceipt(Buffer.from(await file.arrayBuffer()))).image;
  } catch (err) {
    if (err instanceof InvalidImageError) fail(400, 'INVALID_RECEIPT', err.key);
    throw err;
  }
  const key = newObjectKey('payment-proofs');
  await storage.put('private', key, image, 'image/jpeg');
  try {
    const view = await withActor(c, async (tx) => {
      await tx.execute(sql`select app.attach_payment_proof(${id}, ${key})`);
      return ownPayment(tx, id);
    });
    return c.json(view, 201);
  } catch (err) {
    // Never keep a receipt the database does not know about.
    await storage.delete('private', key).catch(() => undefined);
    throw err;
  }
});

payments.post('/:id/cancel', async (c) => {
  const id = idParam(c.req.param('id'));
  const view = await withActor(c, async (tx) => {
    await tx.execute(sql`select app.cancel_payment(${id})`);
    return ownPayment(tx, id);
  });
  return c.json(view);
});

