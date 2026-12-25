/**
 * Stage 4 flows through the real HTTP API, as separate signed-in members, the owner and the backup reviewer:
 * the plan catalogue and the owner's control of it, the owner's own payment details, starting a payment (unique
 * reference, price by declared residence), receipt images, the owner's queue with the residence flag, approval
 * against a statement line (once, even when repeated or simultaneous), plan levels (upgrade, renewal window,
 * downgrade), waiting renewals, the 72-hour renewal grace, hold, rejection, refunds, manual grant and revoke, takeover carry-over,
 * expiry warnings and their emails, and the Turnstile bot check.
 */
import assert from 'node:assert/strict';
import { REFUND_TERMS_VERSION } from '@fh/shared';
import { before, describe, test } from 'node:test';
import { and, eq, inArray, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { ADMIN_ROUTES } from '../src/admin/policy.ts';
import { user } from '../src/db/schema/auth.ts';
import { entitlementEvent, paymentChannelSetting, paymentSubmission, productPriceVersion } from '../src/db/schema/billing.ts';
import { auditEvent, notificationOutbox } from '../src/db/schema/operations.ts';
import { sendNotifications } from '../src/jobs/notifications.ts';
import { queueExpiryWarnings } from '../src/jobs/plan-expiry.ts';
import { notificationEmail } from '../src/messaging/templates.ts';
import type { EmailMessage, Messenger } from '../src/messaging/messenger.ts';
import { Client, createTestApp, latestCode, latestInvitationToken, staffBrowser, TEST_PASSWORD, type AdminClient, type Res } from './harness.ts';

let t: Awaited<ReturnType<typeof createTestApp>>;
let owner: AdminClient;
let reviewer: AdminClient;
let image: Buffer;

const ok = (res: Res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body;
};
const rejected = (res: Res, status: number, code: string) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.code, code, JSON.stringify(res.body));
};
const DAY = 86_400_000;
const days = (n: number) => new Date(Date.now() + n * DAY);
/** The exact length of a plan event, in hours. */
const hoursOf = (event: { startsAt: Date | null; endsAt: Date | null }) => (event.endsAt!.getTime() - event.startsAt!.getTime()) / 3_600_000;
const scalar = async <T>(query: ReturnType<typeof sql>) => ((await t.db.execute(query)).rows[0] as { v: T }).v;

let phoneSeq = 100;
const nextPhone = () => `+9477555${String(phoneSeq++).padStart(4, '0')}`;

const base = {
  countryCode: 'LK',
  city: 'Colombo',
  occupation: 'Engineer',
  education: 'BSc',
  maritalStatus: 'never_married',
  bio: 'Kind, steady and close to family; looking for an honest shared future.',
};

type Member = { client: Client; profileId: string };

async function staffClient(email: string, role: 'owner' | 'backup_reviewer'): Promise<AdminClient> {
  return staffBrowser(t, email, role);
}

async function verifiedClient(email: string, name: string, phone = nextPhone()): Promise<Client> {
  const client = await t.client().signIn(email, name);
  ok(await client.verifyPhone(phone));
  const submitted = ok(await client.sendDocument(), 201);
  ok(await reviewer.post(`/api/admin/staff/verification/${submitted.id}/decision`, { decision: 'approved' }));
  return client;
}

async function publishedMember(email: string, name: string, fields: Record<string, unknown> = {}, phone?: string): Promise<Member> {
  const client = await verifiedClient(email, name, phone);
  const created = ok(await client.post('/api/v1/profiles', { management: 'self', adultDeclared: true }), 201);
  ok(
    await client.patch(`/api/v1/profiles/${created.id}`, {
      version: created.version,
      ...base,
      displayName: name,
      gender: 'woman',
      birthDate: '1995-03-03',
      heightCm: 160,
      ...fields,
    }),
  );
  ok(await client.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'phone', value: nextPhone() }), 201);
  ok(await client.post(`/api/v1/profiles/${created.id}/publish`));
  return { client, profileId: created.id };
}

function receiptForm(bytes: Buffer = image, name = 'receipt.jpg', type = 'image/jpeg') {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(bytes)], name, { type }));
  return form;
}

const start = (m: Member, planId: string, extra: Record<string, unknown> = {}) =>
  m.client.post(`/api/v1/profiles/${m.profileId}/payments`, {
    planId,
    channel: 'lkr_bank_transfer',
    confirmRefundTerms: true,
    refundTermsVersion: REFUND_TERMS_VERSION,
    ...extra,
  });
const uploadReceipt = (m: Member | Client, paymentId: string, form = receiptForm()) =>
  ('client' in m ? m.client : m).post(`/api/v1/payments/${paymentId}/proof`, form);
/** Starts a payment and sends one receipt: it is then waiting for the owner. */
async function paid(m: Member, planId: string, extra: Record<string, unknown> = {}) {
  const payment = ok(await start(m, planId, extra), 201);
  ok(await uploadReceipt(m, payment.id), 201);
  return payment as { id: string; reference: string };
}
/** The owner's review: where the payer lives is confirmed as declared first (pricing v1.1), then the payment is approved. */
async function approve(paymentId: string, settlementRef: string) {
  const { payer, residence } = ok(await owner.get(`/api/admin/owner/payments/${paymentId}`));
  if (residence.status === 'declared') ok(await owner.post(`/api/admin/owner/members/${payer.userId}/residence`, { country: residence.country }));
  return approveOnly(paymentId, settlementRef);
}
const approveOnly = (paymentId: string, settlementRef: string) =>
  owner.post(`/api/admin/owner/payments/${paymentId}/approve`, { settlementRef });
const userIdOf = (m: Member) => scalar<string>(sql`select created_by_user_id as v from profile where id = ${m.profileId}`);
/** As if the member had given this country at registration (`null`: an account made before it was asked). */
const livesIn = async (m: Member, country: string | null) =>
  t.db.execute(sql`update member_account set residence_country = ${country}, residence_confirmed_at = null,
                     residence_status = ${country && 'declared'}::residence_status where user_id = ${await userIdOf(m)}`);
const usage = async (m: Member) => ok(await m.client.get(`/api/v1/profiles/${m.profileId}/plan`));
const billing = async (m: Member) => ok(await m.client.get(`/api/v1/profiles/${m.profileId}/billing`));
const option = (overview: { options: { id: string; change: unknown }[] }, planId: string) =>
  overview.options.find((o) => o.id === planId)!.change as { kind: string; reason: string | null; lostDays: number; lostValues: { currency: string; amountMinor: number }[]; renewalOpensAt: string | null; startsAt: string | null };
const sendRequest = (from: Member, to: Member) =>
  from.client.post(`/api/v1/profiles/${from.profileId}/interests`, { receiverProfileId: to.profileId, confirmSharing: true });
/** What was done to `entityId`, in order. Opening its detail page is audited too (admin/policy.ts) but left out here. */
const auditActions = async (entityId: string) =>
  (await t.db.select({ action: auditEvent.action }).from(auditEvent).where(eq(auditEvent.entityId, entityId)).orderBy(auditEvent.seq))
    .map((a) => a.action)
    .filter((action) => action !== 'payment.viewed');
/** A plan event written straight into the database, to place a plan's end in the past or near future. */
const planEnding = (profileId: string, endsAt: Date, planId = 'starter_1m') =>
  t.db.insert(entitlementEvent).values({ profileId, kind: 'grant', planId, startsAt: new Date(endsAt.getTime() - 30 * DAY), endsAt, dailyRequestCap: 5, monthlyRequestCap: 30 });

let amal: Member; // receives requests
let chathu: Member; // Starter, then upgrades
let esha: Member; // simultaneous approval, then a refund
let gita: Member; // lives in the UK but declares Sri Lanka
let lahi: Member; // rejected, then starts again

before(async () => {
  t = await createTestApp();
  image = await sharp({ create: { width: 900, height: 700, channels: 3, background: '#d8c7b0' } }).jpeg().toBuffer();
  reviewer = await staffClient('reviewer@favoritehearts.test', 'backup_reviewer');
  owner = await staffClient('owner@favoritehearts.test', 'owner');
  amal = await publishedMember('amal@example.test', 'Amal', { gender: 'man', birthDate: '1992-01-01', heightCm: 175 });
  chathu = await publishedMember('chathu@example.test', 'Chathu');
  esha = await publishedMember('esha@example.test', 'Esha');
  gita = await publishedMember('gita@example.test', 'Gita', { countryCode: 'GB', city: 'London' }, '+447700900123');
  lahi = await publishedMember('lahi@example.test', 'Lahi');
});

describe('the plan catalogue (section 2)', () => {
  test('anyone can read the three plans with their LKR and USD prices', async () => {
    const { plans } = ok(await t.client().get('/api/v1/plans'));
    assert.deepEqual(
      plans.map((p: { id: string; name: string; level: number }) => [p.id, p.name, p.level]),
      [
        ['starter_1m', 'Starter', 1],
        ['premium_3m', 'Premium 3 months', 2],
        ['premium_6m', 'Premium 6 months', 2],
      ],
    );
    const prices = Object.fromEntries(
      plans.map((p: { id: string; prices: { currency: string; amountMinor: number }[] }) => [
        p.id,
        Object.fromEntries(p.prices.map((x) => [x.currency, x.amountMinor])),
      ]),
    );
    assert.deepEqual(prices, {
      starter_1m: { LKR: 199000, USD: 1500 },
      premium_3m: { LKR: 499000, USD: 3900 },
      premium_6m: { LKR: 849000, USD: 6900 },
    });
    assert.deepEqual(
      plans.map((p: { dailyRequestCap: number; monthlyRequestCap: number | null }) => [p.dailyRequestCap, p.monthlyRequestCap]),
      [[5, 30], [30, null], [30, null]],
    );
    assert.deepEqual(
      plans.map((p: { termDays: number; shortlistLimit: number | null; includedBoosts: number }) => [p.termDays, p.shortlistLimit, p.includedBoosts]),
      [[30, 20, 0], [90, null, 1], [180, null, 2]],
    );
  });

  test('beside the plans, the pricing page gets what is free and the Boost, which goes while Boosts are not on sale', async () => {
    const shown = async () => ok(await t.client().get('/api/v1/plans'));
    const before = await shown();
    assert.equal(before.freeShortlistLimit, 10);
    assert.deepEqual(before.boost, {
      prices: [
        { currency: 'LKR', amountMinor: 69900, durationHours: 168 },
        { currency: 'USD', amountMinor: 500, durationHours: 168 },
      ],
    });
    ok(await owner.put('/api/admin/settings/boost_enabled', { value: 0, reason: 'Testing the pricing page' }));
    ok(await owner.put('/api/admin/settings/shortlist_limit', { value: 12, reason: 'Testing the pricing page' }));
    const after = await shown();
    assert.deepEqual([after.boost, after.freeShortlistLimit, after.plans.length], [null, 12, 3]);
    ok(await owner.put('/api/admin/settings/boost_enabled', { value: 1, reason: 'Testing the pricing page' }));
    ok(await owner.put('/api/admin/settings/shortlist_limit', { value: 10, reason: 'Testing the pricing page' }));
  });
});

describe('payments are the owner’s alone (sections 9, 10)', () => {
  test('the backup reviewer, members and visitors are refused on every owner route', async () => {
    const routes: [string, string][] = [
      ['GET', '/api/admin/owner/plans'],
      ['POST', '/api/admin/owner/plans'],
      ['PATCH', '/api/admin/owner/plans/starter_1m'],
      ['DELETE', '/api/admin/owner/plans/starter_1m'],
      ['POST', '/api/admin/owner/plans/starter_1m/prices'],
      ['GET', '/api/admin/owner/payment-settings'],
      ['PUT', '/api/admin/owner/payment-settings/lkr_bank_transfer'],
      ['GET', '/api/admin/owner/payments'],
      ['GET', '/api/admin/owner/payments/00000000-0000-4000-8000-000000000000'],
      ['POST', '/api/admin/owner/payments/00000000-0000-4000-8000-000000000000/approve'],
      ['POST', '/api/admin/owner/payments/00000000-0000-4000-8000-000000000000/refund'],
      ['GET', `/api/admin/owner/profiles/${amal?.profileId}/plan`],
      ['POST', `/api/admin/owner/profiles/${amal?.profileId}/plan/grant`],
    ];
    for (const [method, path] of routes) {
      rejected(await reviewer.request(method, path, method === 'GET' || method === 'DELETE' ? undefined : {}), 403, 'FORBIDDEN');
      // A member's or visitor's browser is not the admin site: refused before any session is even looked at.
      rejected(await amal.client.request(method, path, method === 'GET' || method === 'DELETE' ? undefined : {}), 403, 'ADMIN_HEADER_REQUIRED');
      rejected(await t.client().request(method, path, method === 'GET' || method === 'DELETE' ? undefined : {}), 403, 'ADMIN_HEADER_REQUIRED');
      // Even with the admin site's header, a member session is not an admin one.
      amal.client.headers = { 'x-fh-admin': '1' };
      const asMember = await amal.client.request(method, path, method === 'GET' || method === 'DELETE' ? undefined : {});
      assert.ok([401, 403].includes(asMember.status), `${method} ${path}: ${JSON.stringify(asMember.body)}`);
      amal.client.headers = {};
    }
  });
});

describe('payment details come only from the owner (section 9: never invented)', () => {
  test('nothing is pre-filled, so members cannot pay until the owner enters real details', async () => {
    const { settings } = ok(await owner.get('/api/admin/owner/payment-settings'));
    assert.deepEqual(
      settings.map((s: { channel: string; currency: string; enabled: boolean; instructions: string | null }) => [s.channel, s.currency, s.enabled, s.instructions]),
      [
        ['lkr_bank_transfer', 'LKR', false, null],
        ['usd_swift', 'USD', false, null],
        ['wise', 'USD', false, null],
        ['paypal', 'USD', false, null],
      ],
    );
    const overview = await billing(chathu);
    assert.ok(overview.channels.every((c: { available: boolean }) => !c.available));
    rejected(await start(chathu, 'starter_1m'), 409, 'CHANNEL_UNAVAILABLE');
  });

  test('the owner enters the details and switches a channel on; every change is audited', async () => {
    rejected(await owner.put('/api/admin/owner/payment-settings/lkr_bank_transfer', { enabled: true, instructions: null }), 400, 'VALIDATION');
    const details = 'TEST ONLY - not a real account. Bank: Test Bank, Account: 0000000000, Name: Test Owner';
    const saved = ok(await owner.put('/api/admin/owner/payment-settings/lkr_bank_transfer', { enabled: true, instructions: details }));
    assert.equal(saved.enabled, true);
    ok(await owner.put('/api/admin/owner/payment-settings/wise', { enabled: true, instructions: 'TEST ONLY - Wise account test@example.test' }));
    const [logged] = await t.db.select().from(auditEvent).where(and(eq(auditEvent.action, 'payment_settings.updated'), eq(auditEvent.entityId, 'lkr_bank_transfer')));
    assert.deepEqual(logged?.metadata, { before: { enabled: false, instructions: null }, after: { enabled: true, instructions: details } });
    const overview = await billing(chathu);
    assert.deepEqual(
      overview.channels.filter((c: { available: boolean }) => c.available).map((c: { channel: string }) => c.channel),
      ['lkr_bank_transfer', 'wise'],
    );
  });
});

describe('the owner manages plans (owner decision, 29 Oct 2026: full control)', () => {
  test('adds, renames, re-prices, retires and deletes a plan nobody bought', async () => {
    const created = ok(
      await owner.post('/api/admin/owner/plans', {
        id: 'trial_2m',
        name: 'Trial',
        tier: 'starter',
        level: 1,
        termDays: 45,
        dailyRequestCap: 3,
        monthlyRequestCap: 20,
        shortlistLimit: 15,
        includedBoosts: 1,
        prices: { LKR: 100000, USD: null },
      }),
      201,
    );
    assert.deepEqual(created.prices.map((p: { currency: string; amountMinor: number }) => [p.currency, p.amountMinor]), [['LKR', 100000]]);
    assert.deepEqual([created.termDays, created.shortlistLimit, created.includedBoosts], [45, 15, 1]);
    rejected(await owner.post('/api/admin/owner/plans', { ...created, id: 'trial_2m', prices: { LKR: 1 } }), 400, 'VALIDATION');
    rejected(
      await owner.post('/api/admin/owner/plans', { id: 'trial_2m', name: 'Again', tier: 'starter', level: 1, termDays: 30, dailyRequestCap: 1, prices: { LKR: 1 } }),
      409,
      'PLAN_EXISTS',
    );
    assert.ok(ok(await t.client().get('/api/v1/plans')).plans.some((p: { id: string }) => p.id === 'trial_2m'));

    assert.equal(ok(await owner.patch('/api/admin/owner/plans/trial_2m', { name: 'Trial plus', description: 'Two months to try' })).name, 'Trial plus');
    const edited = ok(await owner.patch('/api/admin/owner/plans/trial_2m', { termDays: 60, shortlistLimit: null, includedBoosts: 2 }));
    assert.deepEqual([edited.termDays, edited.shortlistLimit, edited.includedBoosts], [60, null, 2]);
    for (const wrong of [{ termDays: 0 }, { termDays: 731 }, { shortlistLimit: 0 }, { includedBoosts: 21 }]) {
      rejected(await owner.patch('/api/admin/owner/plans/trial_2m', wrong), 400, 'VALIDATION');
    }
    const repriced = ok(await owner.post('/api/admin/owner/plans/trial_2m/prices', { currency: 'LKR', amountMinor: 120000 }));
    assert.equal(repriced.prices[0].amountMinor, 120000);
    assert.deepEqual(
      repriced.priceHistory.map((v: { amountMinor: number; effectiveTo: string | null }) => [v.amountMinor, v.effectiveTo === null]),
      [[120000, true], [100000, false]],
      'the old price is closed, never edited',
    );
    ok(await owner.patch('/api/admin/owner/plans/trial_2m', { active: false }));
    assert.ok(!ok(await t.client().get('/api/v1/plans')).plans.some((p: { id: string }) => p.id === 'trial_2m'), 'retired plans are not sold');

    assert.equal((await owner.delete('/api/admin/owner/plans/trial_2m')).status, 204);
    assert.ok(!ok(await owner.get('/api/admin/owner/plans')).plans.some((p: { id: string }) => p.id === 'trial_2m'));
    assert.deepEqual(await auditActions('trial_2m'), ['plan.created', 'plan.updated', 'plan.updated', 'price.changed', 'plan.retired', 'plan.deleted']);
  });

  test('a new price never changes a payment already started (spec M01); a used plan is retired, not deleted', async () => {
    ok(
      await owner.post('/api/admin/owner/plans', {
        id: 'quote_1m',
        name: 'Quote test',
        tier: 'starter',
        level: 1,
        termDays: 30,
        dailyRequestCap: 5,
        prices: { LKR: 100000, USD: 1000 },
      }),
      201,
    );
    const payment = ok(await start(esha, 'quote_1m'), 201);
    assert.equal(payment.amountMinor, 100000);
    ok(await owner.post('/api/admin/owner/plans/quote_1m/prices', { currency: 'LKR', amountMinor: 150000 }));
    assert.equal(ok(await esha.client.get(`/api/v1/payments/${payment.id}`)).amountMinor, 100000, 'the quote keeps its price');
    rejected(await owner.delete('/api/admin/owner/plans/quote_1m'), 409, 'PLAN_IN_USE');

    // Cancelled before any receipt: the owner may delete that payment, and then the plan.
    assert.equal(ok(await esha.client.post(`/api/v1/payments/${payment.id}/cancel`)).status, 'cancelled');
    assert.equal((await owner.delete(`/api/admin/owner/payments/${payment.id}`)).status, 204);
    assert.equal((await owner.delete('/api/admin/owner/plans/quote_1m')).status, 204);
    assert.deepEqual(await auditActions(payment.id), ['payment.deleted']);
  });
});

describe('starting a payment (sections 2, 3, 9)', () => {
  test('refund terms: the payer confirms the version on their screen; an app loaded before they changed has to load again', async () => {
    const m = await publishedMember('terms@example.test', 'Tharu');
    for (const shown of [undefined, 'refund-v1']) {
      rejected(await start(m, 'starter_1m', { refundTermsVersion: shown }), 409, 'REFUND_TERMS_CHANGED');
      const boost = await m.client.post(`/api/v1/profiles/${m.profileId}/boosts`, { channel: 'lkr_bank_transfer', confirmRefundTerms: true, refundTermsVersion: shown });
      rejected(boost, 409, 'REFUND_TERMS_CHANGED');
    }
    const payment = ok(await start(m, 'starter_1m'), 201);
    const stored = () => scalar<string>(sql`select refund_terms_version as v from payment_submission where id = ${payment.id}`);
    assert.equal(await stored(), 'refund-v2');
    // Started before the change: it keeps the version its payer confirmed, also when the same order is opened again.
    await t.db.execute(sql`update payment_submission set refund_terms_version = 'refund-v1' where id = ${payment.id}`);
    assert.equal(ok(await start(m, 'starter_1m'), 201).id, payment.id);
    assert.equal(await stored(), 'refund-v1');
    ok(await m.client.post(`/api/v1/payments/${payment.id}/cancel`));
  });

  test('the price follows the declared residence, and the channel must carry that currency', async () => {
    rejected(await start(chathu, 'starter_1m', { confirmRefundTerms: false }), 400, 'VALIDATION');
    await livesIn(chathu, 'GB');
    rejected(await start(chathu, 'starter_1m'), 400, 'CHANNEL_CURRENCY');
    rejected(await start(chathu, 'starter_1m', { channel: 'usd_swift' }), 409, 'CHANNEL_UNAVAILABLE');
    const abroad = ok(await start(chathu, 'starter_1m', { channel: 'wise' }), 201);
    assert.deepEqual([abroad.currency, abroad.amountMinor, abroad.status], ['USD', 1500, 'awaiting_proof']);
    assert.match(abroad.reference, /^FH[2-9A-HJKMNP-Z]{6}$/);
    assert.match(abroad.instructions, /Wise account/);
    assert.equal((await billing(chathu)).residence.country, 'GB');

    // One open payment per profile: the same choice returns it; another plan must wait.
    assert.equal(ok(await start(chathu, 'starter_1m', { channel: 'wise' }), 201).id, abroad.id);
    rejected(await start(chathu, 'premium_3m', { channel: 'wise' }), 409, 'PAYMENT_OPEN');
    assert.equal(ok(await chathu.client.post(`/api/v1/payments/${abroad.id}/cancel`)).status, 'cancelled');
    rejected(await chathu.client.post(`/api/v1/payments/${abroad.id}/cancel`), 409, 'PAYMENT_NOT_CANCELLABLE');

    await livesIn(chathu, 'LK');
    const local = ok(await start(chathu, 'starter_1m'), 201);
    assert.deepEqual([local.currency, local.amountMinor, local.termDays], ['LKR', 199000, 30]);
    assert.notEqual(local.reference, abroad.reference);
    const overview = await billing(chathu);
    assert.equal(overview.openPayment.id, local.id);
    assert.deepEqual(overview.history.map((p: { status: string }) => p.status), ['awaiting_proof', 'cancelled']);
  });

  test('only someone running a published profile can pay for it, and only they see the payment', async () => {
    const dilan = await t.client().signIn('dilan@example.test', 'Dilan');
    const draft = ok(await dilan.post('/api/v1/profiles', { management: 'self', adultDeclared: true }), 201);
    rejected(
      await dilan.post(`/api/v1/profiles/${draft.id}/payments`, { planId: 'starter_1m', channel: 'lkr_bank_transfer', confirmRefundTerms: true, refundTermsVersion: REFUND_TERMS_VERSION }),
      409,
      'PROFILE_NOT_PUBLISHED',
    );
    rejected(await amal.client.post(`/api/v1/profiles/${chathu.profileId}/payments`, { planId: 'starter_1m', channel: 'lkr_bank_transfer', confirmRefundTerms: true, refundTermsVersion: REFUND_TERMS_VERSION }), 404, 'NOT_FOUND');
    const { openPayment } = await billing(chathu);
    rejected(await amal.client.get(`/api/v1/payments/${openPayment.id}`), 404, 'NOT_FOUND');
    rejected(await uploadReceipt(amal, openPayment.id), 404, 'NOT_FOUND');
    rejected(await amal.client.get(`/api/v1/profiles/${chathu.profileId}/billing`), 404, 'NOT_FOUND');
  });
});

describe('receipts (owner decision, 29 Oct 2026: photos and screenshots only)', () => {
  test('a PDF, a fake image or an oversize file is refused; images are re-encoded and kept privately', async () => {
    const { openPayment } = await billing(chathu);
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
    rejected(await uploadReceipt(chathu, openPayment.id, receiptForm(pdf, 'receipt.pdf', 'application/pdf')), 400, 'INVALID_RECEIPT');
    rejected(await uploadReceipt(chathu, openPayment.id, receiptForm(Buffer.from('not an image'), 'receipt.jpg')), 400, 'INVALID_RECEIPT');
    rejected(await uploadReceipt(chathu, openPayment.id, receiptForm(Buffer.alloc(5.5 * 1024 * 1024, 1), 'big.png', 'image/png')), 400, 'INVALID_RECEIPT');
    const before = new Set(t.files.keys());

    const photo = await sharp({ create: { width: 800, height: 1000, channels: 3, background: '#f4f1ea' } })
      .jpeg()
      .withMetadata({ exif: { IFD0: { Copyright: 'secret-gps-and-device' } } })
      .toBuffer();
    assert.ok(photo.includes(Buffer.from('secret-gps-and-device')), 'the upload carries EXIF metadata');
    const sent = ok(await uploadReceipt(chathu, openPayment.id, receiptForm(photo, 'receipt-photo.jpg')), 201);
    assert.deepEqual([sent.status, sent.proofCount], ['pending_review', 1]);
    assert.ok(sent.proofSubmittedAt);
    const added = [...t.files.keys()].filter((k) => !before.has(k));
    assert.equal(added.length, 1);
    assert.match(added[0]!, /^private\/payment-proofs\/\d{4}\/\d{2}\//);
    const stored = t.files.get(added[0]!)!;
    assert.equal((await sharp(stored).metadata()).format, 'jpeg');
    assert.ok(!stored.includes(Buffer.from('secret-gps-and-device')), 'metadata is dropped');
  });

  test('screenshots are accepted too, and every receipt is kept, up to five', async () => {
    const { openPayment } = await billing(chathu);
    const screenshot = await sharp({ create: { width: 400, height: 800, channels: 4, background: '#ffffff' } }).png().toBuffer();
    assert.equal(ok(await uploadReceipt(chathu, openPayment.id, receiptForm(screenshot, 'screenshot.png', 'image/png')), 201).proofCount, 2);
    for (let n = 3; n <= 5; n += 1) assert.equal(ok(await uploadReceipt(chathu, openPayment.id), 201).proofCount, n);
    rejected(await uploadReceipt(chathu, openPayment.id), 409, 'PROOF_LIMIT');
  });
});

describe('the owner’s queue (sections 2, 9)', () => {
  test('waiting payments come first, with signs that the declared residence may not match', async () => {
    // Gita lives in London with a UK phone but declares Sri Lanka, so she is quoted the local price.
    const payment = await paid(gita, 'starter_1m');
    const { payments } = ok(await owner.get('/api/admin/owner/payments?status=pending_review'));
    const flagged = payments.find((p: { id: string }) => p.id === payment.id);
    assert.deepEqual(flagged.residenceFlags, ['profile_country_differs', 'phone_country_differs']);
    assert.deepEqual([flagged.currency, flagged.amountMinor, flagged.residenceCountry, flagged.profile.countryCode], ['LKR', 199000, 'LK', 'GB']);
    assert.equal(flagged.status, 'pending_review', 'a flag is for review, never an automatic rejection');
    const chathuPayment = payments.find((p: { profile: { id: string } }) => p.profile.id === chathu.profileId);
    assert.deepEqual(chathuPayment.residenceFlags, []);
    assert.equal(payments[0].id, chathuPayment.id, 'the oldest receipt first');

    // The owner looks up the reference as written on the bank statement.
    const typed = `${payment.reference.slice(0, 2).toLowerCase()}-${payment.reference.slice(2)}`;
    const found = ok(await owner.get(`/api/admin/owner/payments?q=${encodeURIComponent(typed)}`)).payments;
    assert.deepEqual(found.map((p: { id: string }) => p.id), [payment.id]);
  });

  test('each receipt opens through a short-lived link, and every look is audited', async () => {
    const { openPayment } = await billing(chathu);
    const detail = ok(await owner.get(`/api/admin/owner/payments/${openPayment.id}`));
    assert.equal(detail.proofs.length, 5);
    assert.deepEqual(detail.changeNow, { kind: 'new', reason: null, lostDays: 0, lostValues: [], renewalOpensAt: null, startsAt: null });
    const link = ok(await owner.get(`/api/admin/owner/payments/${openPayment.id}/proofs/${detail.proofs[0].id}`));
    assert.match(link.url, /^https:\/\/storage\.test\/private\/payment-proofs\//);
    assert.deepEqual(await auditActions(openPayment.id), ['payment.proof_viewed']);
  });
});

describe('approval (section 9): matched in the statement, used once, never twice', () => {
  test('the owner records the statement line; the plan starts now for exactly 720 hours', async () => {
    const { openPayment } = await billing(chathu);
    rejected(await owner.post(`/api/admin/owner/payments/${openPayment.id}/approve`, {}), 400, 'VALIDATION');
    const result = ok(await approve(openPayment.id, 'BOC 2026-10-29 FT1001'));
    assert.deepEqual([result.status, result.kind, result.lostDays], ['approved', 'grant', 0]);
    assert.ok(Math.abs(new Date(result.startsAt).getTime() - Date.now()) < 60_000);
    const [grant] = await t.db.select().from(entitlementEvent).where(eq(entitlementEvent.id, result.entitlementId));
    assert.equal(hoursOf(grant!), 720, 'Starter: 30 days of 24 hours');
    assert.deepEqual([grant!.shortlistLimit, grant!.includedBoosts], [20, 0], 'the plan event keeps what was bought');

    const plan = await usage(chathu);
    assert.deepEqual([plan.active, plan.planName, plan.inGrace, plan.daily.cap, plan.monthly.cap], [true, 'Starter', false, 5, 30]);
    ok(await sendRequest(chathu, amal), 201);
    const [email] = await t.db.select().from(notificationOutbox).where(eq(notificationOutbox.eventKey, `payment.approved:${openPayment.id}`));
    assert.equal(email?.template, 'payment_approved');
    assert.deepEqual(await auditActions(openPayment.id), ['payment.proof_viewed', 'payment.approved']);
  });

  test('simultaneous or repeated approvals give one plan term (spec M05)', async () => {
    const payment = await paid(esha, 'starter_1m');
    const results = await Promise.all([approve(payment.id, 'BOC 2026-10-29 FT2002'), approve(payment.id, 'BOC 2026-10-29 FT2002')]);
    assert.deepEqual(results.map((r) => r.status), [200, 200]);
    assert.deepEqual(results.map((r) => r.body.status).sort(), ['already_approved', 'approved']);
    assert.equal(results[0]!.body.entitlementId, results[1]!.body.entitlementId);
    assert.equal(ok(await approve(payment.id, ' boc 2026-10-29   ft2002 ')).status, 'already_approved');
    rejected(await approve(payment.id, 'BOC 2026-10-29 FT9999'), 409, 'ALREADY_DECIDED');
    const grants = await t.db.select().from(entitlementEvent).where(eq(entitlementEvent.paymentSubmissionId, payment.id));
    assert.equal(grants.length, 1);
    assert.deepEqual((await auditActions(payment.id)).filter((a) => a === 'payment.approved'), ['payment.approved']);
    // Underneath, the database refuses a second grant for the same payment even from its owner role.
    await assert.rejects(
      t.db.insert(entitlementEvent).values({ profileId: esha.profileId, kind: 'grant', planId: 'starter_1m', paymentSubmissionId: payment.id, startsAt: new Date(), endsAt: days(30) }),
      (err: { cause?: { constraint?: string } }) => err.cause?.constraint === 'entitlement_event_one_grant_per_payment_idx',
    );
  });

  test('one statement line pays for one payment only', async () => {
    const { openPayment } = await billing(gita);
    rejected(await approve(openPayment.id, 'boc 2026-10-29 ft1001'), 409, 'SETTLEMENT_USED');
    assert.equal(ok(await gita.client.get(`/api/v1/payments/${openPayment.id}`)).status, 'pending_review');
  });
});

describe('plan levels (owner decision, 29 Oct 2026)', () => {
  test('an upgrade replaces the plan on approval, after the member confirms the days lost (M07)', async () => {
    const overview = await billing(chathu);
    assert.equal(option(overview, 'starter_1m').reason, 'renewal_window');
    const upgrade = option(overview, 'premium_3m');
    assert.equal(upgrade.kind, 'upgrade');
    assert.ok(upgrade.lostDays >= 28 && upgrade.lostDays <= 31, String(upgrade.lostDays));
    rejected(await start(chathu, 'premium_3m'), 400, 'LOST_DAYS_UNCONFIRMED');
    const payment = await paid(chathu, 'premium_3m', { confirmLostDays: true });
    assert.equal(ok(await chathu.client.get(`/api/v1/payments/${payment.id}`)).lostDays, upgrade.lostDays);
    const result = ok(await approve(payment.id, 'BOC 2026-10-29 FT1002'));
    assert.equal(result.kind, 'replace');
    const plan = await usage(chathu);
    assert.deepEqual([plan.planName, plan.daily.cap, plan.monthly], ['Premium 3 months', 30, null]);
  });

  test('a lower level is blocked while a plan is active (M08)', async () => {
    const overview = await billing(chathu);
    assert.deepEqual([option(overview, 'starter_1m').kind, option(overview, 'starter_1m').reason], ['blocked', 'downgrade']);
    rejected(await start(chathu, 'starter_1m'), 409, 'PLAN_DOWNGRADE');
  });

  test('the same plan renews only in its last 7 days (M08)', async () => {
    const mala = await publishedMember('mala@example.test', 'Mala');
    await planEnding(mala.profileId, new Date(Date.now() + 7 * DAY + 60_000));
    const early = option(await billing(mala), 'starter_1m');
    assert.deepEqual([early.kind, early.reason], ['blocked', 'renewal_window']);
    assert.ok(Math.abs(new Date(early.renewalOpensAt!).getTime() - (Date.now() + 60_000)) < 30_000);
    rejected(await start(mala, 'starter_1m'), 409, 'RENEWAL_TOO_EARLY');
    await planEnding(mala.profileId, new Date(Date.now() + 7 * DAY - 60_000));
    const renewal = option(await billing(mala), 'starter_1m');
    assert.deepEqual([renewal.kind, renewal.lostDays], ['renewal', 0]);
  });

  test('a plan approved after the old one ended starts from the approval', async () => {
    const nala = await publishedMember('nala@example.test', 'Nala');
    await planEnding(nala.profileId, days(-10));
    assert.equal(option(await billing(nala), 'starter_1m').kind, 'new');
    const payment = await paid(nala, 'starter_1m');
    const result = ok(await approve(payment.id, 'BOC 2026-10-29 FT3004'));
    assert.equal(result.kind, 'grant');
    assert.ok(Math.abs(new Date(result.startsAt).getTime() - Date.now()) < 60_000);
  });

  test('terms are exactly 720, 2,160 and 4,320 hours, paid or granted', async () => {
    const lots: [string, number, number | null, number][] = [['starter_1m', 720, 20, 0], ['premium_3m', 2160, null, 1], ['premium_6m', 4320, null, 2]];
    for (const [i, [planId, hours, shortlistLimit, includedBoosts]] of lots.entries()) {
      const m = await publishedMember(`term${i}@example.test`, `Term${'abc'[i]}`);
      const payment = await paid(m, planId);
      const result = ok(await approve(payment.id, `BOC TERM-${i}`));
      const [event] = await t.db.select().from(entitlementEvent).where(eq(entitlementEvent.id, result.entitlementId));
      assert.deepEqual([hoursOf(event!), event!.shortlistLimit, event!.includedBoosts], [hours, shortlistLimit, includedBoosts], planId);

      const g = await publishedMember(`grant${i}@example.test`, `Grant${'abc'[i]}`);
      ok(await owner.post(`/api/admin/owner/profiles/${g.profileId}/plan/grant`, { planId, reason: 'Testing the term' }), 201);
      const [granted] = await t.db.select().from(entitlementEvent).where(eq(entitlementEvent.profileId, g.profileId));
      assert.deepEqual([hoursOf(granted!), granted!.shortlistLimit, granted!.includedBoosts], [hours, shortlistLimit, includedBoosts], `${planId} granted`);
    }
    // The clock never matters: 31 January, a leap February and a change to summer time are all 24-hour days.
    const end = (starts: string, n: number) => scalar<string>(sql`select to_char(app.term_end(${starts}::timestamptz, ${n}) at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as v`);
    assert.equal(await end('2027-01-31 10:15Z', 30), '2027-03-02 10:15');
    assert.equal(await end('2028-01-31 10:15Z', 30), '2028-03-01 10:15');
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`set local time zone 'Europe/London'`);
      const [row] = (await tx.execute(sql`select extract(epoch from app.term_end('2027-03-20 12:00Z', 30) - '2027-03-20 12:00Z'::timestamptz) / 3600 as v`)).rows as { v: string }[];
      assert.equal(Number(row!.v), 720);
    });
  });

  test('a payment keeps what it was quoted when the plan is edited before it is approved', async () => {
    const plan = { id: 'snap_plan', name: 'Snapshot', tier: 'starter', level: 1, termDays: 40, dailyRequestCap: 4, monthlyRequestCap: 25, shortlistLimit: 12, includedBoosts: 1, prices: { LKR: 90000, USD: 900 } };
    ok(await owner.post('/api/admin/owner/plans', plan), 201);
    const m = await publishedMember('snapshot@example.test', 'Snappy');
    const payment = await paid(m, 'snap_plan');
    ok(await owner.patch('/api/admin/owner/plans/snap_plan', { termDays: 7, dailyRequestCap: 1, monthlyRequestCap: 1, shortlistLimit: 1, includedBoosts: 0 }));
    const { plan: quoted } = ok(await owner.get(`/api/admin/owner/payments/${payment.id}`));
    assert.deepEqual([quoted.termDays, quoted.termMonths, quoted.shortlistLimit, quoted.includedBoosts], [40, null, 12, 1]);
    const result = ok(await approve(payment.id, 'BOC SNAP-1'));
    const [event] = await t.db.select().from(entitlementEvent).where(eq(entitlementEvent.id, result.entitlementId));
    assert.deepEqual([hoursOf(event!), event!.dailyRequestCap, event!.monthlyRequestCap, event!.shortlistLimit, event!.includedBoosts], [960, 4, 25, 12, 1]);
    ok(await owner.patch('/api/admin/owner/plans/snap_plan', { active: false }));
  });

  test('a payment started before pricing v1.1 still runs the calendar months it was quoted, with no shortlist limit', async () => {
    const m = await publishedMember('oldquote@example.test', 'Oldie');
    const payment = await paid(m, 'starter_1m');
    await t.db.execute(sql`update payment_submission set term_days = null, term_months = 1, shortlist_limit = null, amount_minor = 300000 where id = ${payment.id}`);
    const seen = ok(await owner.get(`/api/admin/owner/payments/${payment.id}`));
    assert.deepEqual([seen.plan.termDays, seen.plan.termMonths, seen.amountMinor], [null, 1, 300000]);
    const result = ok(await approve(payment.id, 'BOC OLD-1'));
    const [event] = await t.db.select().from(entitlementEvent).where(eq(entitlementEvent.id, result.entitlementId));
    const offBy = await scalar<string>(
      sql`select abs(extract(epoch from app.plan_term_end(${event!.startsAt!.toISOString()}::timestamptz, 1) - ${event!.endsAt!.toISOString()}::timestamptz)) as v`,
    );
    assert.ok(Number(offBy) < 0.001, 'one calendar month');
    assert.deepEqual([event!.dailyRequestCap, event!.monthlyRequestCap, event!.shortlistLimit], [5, 30, null]);
  });

  test('Premium 6 months ordered before v1.1 as an upgrade from 3 months now follows it, and no day is lost', async () => {
    const m = await publishedMember('oldupgrade@example.test', 'Oldup');
    const first = ok(await approve((await paid(m, 'premium_3m')).id, 'BOC OLDUP-1'));
    // As the old app stored it: a higher level than 3 months, a term in months, and 90 days the member agreed to lose.
    const old = await t.db.execute(sql`
      insert into payment_submission (profile_id, payer_user_id, product, price_version_id, plan_id, plan_name, plan_level, currency, amount_minor, reference, channel, declared_residence_country,
                                      term_months, daily_request_cap, change_kind, lost_days_ack, refund_terms_version, status, proof_key, proof_submitted_at)
        select profile_id, payer_user_id, 'plan', (select id from price_version where plan_id = 'premium_6m' and currency = 'LKR' order by effective_from limit 1), 'premium_6m', 'Premium 6 months', 3, 'LKR',
               1500000, 'FHOLDUP', 'lkr_bank_transfer', 'LK', 6, 30, 'upgrade', 90, 'refund-v1', 'pending_review', 'k', now()
          from payment_submission where profile_id = ${m.profileId}
        returning id`);
    const result = ok(await approve((old.rows[0] as { id: string }).id, 'BOC OLDUP-2'));
    const [event] = await t.db.select().from(entitlementEvent).where(eq(entitlementEvent.id, result.entitlementId));
    assert.equal(event!.startsAt!.toISOString(), new Date(first.endsAt).toISOString(), 'it starts when the 3 months end');
    assert.equal(event!.endsAt!.getTime(), new Date(await scalar<string>(sql`select app.plan_term_end(${event!.startsAt!.toISOString()}::timestamptz, 6) as v`)).getTime());
    const now = await usage(m);
    assert.deepEqual([now.active, now.planId, now.endsAt, now.renewal.planId], [true, 'premium_3m', first.endsAt, 'premium_6m']);
  });

  test('months, kept only for those old payments, still clamp on the Sri Lanka clock (M09)', async () => {
    const end = (starts: string, months: number) => scalar<string>(sql`select to_char(app.plan_term_end(${starts}::timestamptz, ${months}) at time zone 'Asia/Colombo', 'YYYY-MM-DD HH24:MI') as v`);
    assert.equal(await end('2027-01-31 10:15+05:30', 1), '2027-02-28 10:15');
    assert.equal(await end('2028-01-31 10:15+05:30', 1), '2028-02-29 10:15');
    assert.equal(await end('2026-11-30 09:00+05:30', 3), '2027-02-28 09:00');
    assert.equal(await end('2026-08-31 09:00+05:30', 6), '2027-02-28 09:00');
    // 02:00 on 1 March in Sri Lanka is still 28 February in UTC: the month is counted in Sri Lanka.
    assert.equal(await end('2027-03-01 02:00+05:30', 1), '2027-04-01 02:00');
  });
});

describe('renewal grace (owner, 25 Dec 2026: 72 hours from the end, for a renewal receipt sent before it)', () => {
  /** A member whose plan ended `endedDaysAgo` days ago and whose renewal receipt arrived `sentBeforeEnd` hours before the end. */
  async function lapsed(email: string, name: string, endedDaysAgo: number, sentBeforeEnd: number | null, changeKind = 'renewal') {
    const member = await publishedMember(email, name);
    const endsAt = days(-endedDaysAgo);
    await planEnding(member.profileId, endsAt);
    const payment = await paid(member, 'starter_1m');
    // Started while the plan ran, as a renewal; the test only moves the clock.
    await t.db.update(paymentSubmission).set({ changeKind }).where(eq(paymentSubmission.id, payment.id));
    if (sentBeforeEnd !== null) {
      await t.db.update(paymentSubmission).set({ proofSubmittedAt: new Date(endsAt.getTime() - sentBeforeEnd * 3_600_000) }).where(eq(paymentSubmission.id, payment.id));
    }
    return { member, payment, endsAt };
  }

  test('access continues while a receipt sent before the end waits; a rejection ends it at once', async () => {
    const { member, payment, endsAt } = await lapsed('hasi@example.test', 'Hasi', 1, 2);
    const plan = await usage(member);
    assert.deepEqual([plan.active, plan.inGrace], [true, true]);
    assert.equal(new Date(plan.graceEndsAt).getTime(), endsAt.getTime() + 3 * DAY);
    ok(await sendRequest(member, amal), 201);

    rejected(await owner.post(`/api/admin/owner/payments/${payment.id}/reject`, { reason: 'no' }), 400, 'VALIDATION');
    ok(await owner.post(`/api/admin/owner/payments/${payment.id}/reject`, { reason: 'We could not find this transfer in our statement.' }));
    assert.equal((await usage(member)).active, false);
    rejected(await sendRequest(member, gita), 403, 'PLAN_REQUIRED');
  });

  test('no grace for a receipt sent after the end, or more than 3 days after it', async () => {
    const late = await lapsed('jaya@example.test', 'Jaya', 1, null);
    assert.equal((await usage(late.member)).active, false, 'sent after the end');
    const old = await lapsed('kumu@example.test', 'Kumu', 4, 2);
    assert.equal((await usage(old.member)).active, false, 'more than 3 days ago');
    const upgrade = await lapsed('kira@example.test', 'Kira', 1, 2, 'upgrade');
    assert.equal((await usage(upgrade.member)).active, false, 'only a renewal gives it, not an upgrade');
  });

  test('approved within the 72 hours the new term counts from the old end; approved later, from the approval', async () => {
    const inTime = await lapsed('latha@example.test', 'Latha', 2, 5);
    const seen = ok(await owner.get(`/api/admin/owner/payments/${inTime.payment.id}`));
    assert.deepEqual([seen.changeNow.kind, seen.changeNow.startsAt], ['renewal', inTime.endsAt.toISOString()]);
    const renewed = ok(await approve(inTime.payment.id, 'BOC GRACE-1'));
    assert.deepEqual([renewed.kind, renewed.startsAt], ['renewal', inTime.endsAt.toISOString()]);
    assert.equal((new Date(renewed.endsAt).getTime() - inTime.endsAt.getTime()) / 3_600_000, 720);
    const plan = await usage(inTime.member);
    assert.deepEqual([plan.active, plan.inGrace, plan.endsAt], [true, false, renewed.endsAt]);

    const late = await lapsed('lilani@example.test', 'Lilani', 5, 5);
    const paused = await usage(late.member);
    assert.deepEqual([paused.active, paused.planName, paused.endsAt], [false, 'Starter', late.endsAt.toISOString()], 'the screen can say what ended');
    const back = ok(await approve(late.payment.id, 'BOC GRACE-2'));
    assert.equal(back.kind, 'grant');
    assert.ok(Math.abs(new Date(back.startsAt).getTime() - Date.now()) < 60_000);
    assert.equal((await usage(late.member)).active, true, 'paid features come back with the approval');
  });

  test('a new receipt after a rejection does not bring the access back', async () => {
    const { member, payment } = await lapsed('manel@example.test', 'Manel', 1, 2);
    assert.equal((await usage(member)).active, true);
    ok(await owner.post(`/api/admin/owner/payments/${payment.id}/reject`, { reason: 'We could not find this transfer in our statement.' }));
    const again = await paid(member, 'starter_1m');
    assert.equal((await usage(member)).active, false);
    const result = ok(await approve(again.id, 'BOC GRACE-3'));
    assert.ok(Math.abs(new Date(result.startsAt).getTime() - Date.now()) < 60_000);
  });

  test('a Starter keeps to 30 requests for the term during the 72 hours', async () => {
    const { member } = await lapsed('nadee@example.test', 'Nadee', 1, 2);
    const used = async (count: number) =>
      t.db.execute(sql`
        with sent as (
          insert into interest (sender_profile_id, receiver_profile_id, sender_user_id, share_consent_version, status, created_at, responded_at)
          select ${member.profileId}, ${esha.profileId}, (select candidate_user_id from profile where id = ${member.profileId}), 'test', 'withdrawn', now() - interval '10 days', now() - interval '10 days'
          from generate_series(1, ${count}) returning id)
        insert into quota_ledger (profile_id, interest_id, charged_at) select ${member.profileId}, id, now() - interval '10 days' from sent`);
    await used(29);
    assert.deepEqual((await usage(member)).monthly, { used: 29, cap: 30 });
    ok(await sendRequest(member, amal), 201);
    assert.deepEqual((await usage(member)).monthly, { used: 30, cap: 30 });
    rejected(await sendRequest(member, gita), 429, 'MONTHLY_LIMIT');
  });
});

describe('renewals and upgrades (pricing v1.1, pr-2)', () => {
  let seq = 0;
  const near = (actual: string | Date, expected: Date, message?: string) =>
    assert.ok(Math.abs(new Date(actual).getTime() - expected.getTime()) < 60_000, `${message ?? ''} ${String(actual)} is not near ${expected.toISOString()}`);
  /** Moves the clock: every plan event of the profile happened `n` days earlier. */
  async function daysPass(profileId: string, n: number) {
    await t.db.execute(sql`alter table entitlement_event disable trigger entitlement_event_append_only`);
    await t.db.execute(sql`update entitlement_event set starts_at = starts_at - make_interval(hours => ${n * 24}), ends_at = ends_at - make_interval(hours => ${n * 24}) where profile_id = ${profileId}`);
    await t.db.execute(sql`alter table entitlement_event enable trigger entitlement_event_append_only`);
  }
  /** A paid plan with 5 days left, and with `renew` an approved renewal waiting behind it. */
  async function running(name: string, planId: string, renew: string | null) {
    const n = ++seq;
    const m = await publishedMember(`renew${n}@example.test`, name);
    const first = await paid(m, planId);
    ok(await approve(first.id, `BOC RENEW-${n}A`));
    const length = { starter_1m: 30, premium_3m: 90, premium_6m: 180 }[planId]!;
    await daysPass(m.profileId, length - 5);
    if (!renew) return { m, first, second: null, result: null };
    const second = await paid(m, renew);
    return { m, first, second, result: ok(await approve(second.id, `BOC RENEW-${n}B`)) };
  }

  test('a renewal waits for the current term, which keeps working; then it takes over by itself', async () => {
    const { m, second, result } = await running('Renuka', 'starter_1m', 'starter_1m');
    assert.equal(result.kind, 'renewal');
    near(result.startsAt, days(5), 'starts at the current end');
    near(result.endsAt, days(35), 'for its full 30 days');
    const plan = await usage(m);
    assert.equal(plan.active, true, 'approval does not switch the current plan off');
    near(plan.endsAt, days(5));
    assert.deepEqual([plan.renewal.planName, plan.renewal.startsAt, plan.renewal.endsAt], ['Starter', result.startsAt, result.endsAt]);
    assert.equal(plan.endsAt, plan.renewal.startsAt, 'no gap and no overlap');

    const [email] = await t.db.select().from(notificationOutbox).where(eq(notificationOutbox.eventKey, `payment.approved:${second!.id}`));
    const payload = email!.payload as Record<string, unknown>;
    assert.equal(payload.waiting, true);
    const words = notificationEmail('en', 'payment_approved', payload, 'https://app.test')!;
    assert.equal(words.subject, 'Your renewal is confirmed');
    assert.match(words.text, /starts on .+ when the current one ends/);

    const again = option(await billing(m), 'starter_1m');
    assert.deepEqual([again.kind, again.reason], ['blocked', 'renewal_waiting'], 'at most one waits');
    rejected(await start(m, 'starter_1m'), 409, 'RENEWAL_WAITING');

    await daysPass(m.profileId, 6);
    const next = await usage(m);
    assert.deepEqual([next.active, next.inGrace, next.renewal, next.monthly.used], [true, false, null, 0]);
    near(next.endsAt, days(29));
  });

  test('Premium 3 and 6 months are one tier and renew into each other', async () => {
    for (const [from, to, length] of [['premium_3m', 'premium_6m', 180], ['premium_6m', 'premium_3m', 90]] as const) {
      const { m } = await running('Prema', from, null);
      const change = option(await billing(m), to);
      assert.deepEqual([change.kind, change.lostDays, change.lostValues], ['renewal', 0, []]);
      near(change.startsAt!, days(5));
      const payment = await paid(m, to);
      const result = ok(await approve(payment.id, `BOC TIER-${to}`));
      near(result.endsAt, days(5 + length));
      assert.equal((await usage(m)).planId, from);
    }
  });

  test('an upgrade shows the unused days and their value, with a waiting renewal, and is checked again at approval', async () => {
    const { m } = await running('Upeksha', 'starter_1m', 'starter_1m');
    const change = option(await billing(m), 'premium_3m');
    // 5 of 30 days left of LKR 1,990.00, and all of the second LKR 1,990.00.
    assert.deepEqual([change.kind, change.lostDays], ['upgrade', 35]);
    assert.equal(change.lostValues.length, 1);
    assert.equal(change.lostValues[0]!.currency, 'LKR');
    assert.ok(Math.abs(change.lostValues[0]!.amountMinor - (Math.round((199000 * 5) / 30) + 199000)) <= 5, JSON.stringify(change.lostValues));
    rejected(await start(m, 'premium_3m'), 400, 'LOST_DAYS_UNCONFIRMED');
    rejected(await start(m, 'premium_3m', { confirmLostDays: true, lostDaysShown: 5 }), 409, 'LOST_DAYS_CHANGED');
    const payment = await paid(m, 'premium_3m', { confirmLostDays: true, lostDaysShown: change.lostDays });
    const asked = ok(await owner.get(`/api/admin/owner/payments/${payment.id}`));
    assert.equal(asked.lostDays, 35);
    assert.equal(asked.lostValues[0].currency, 'LKR');
    await daysPass(m.profileId, 2);
    const later = ok(await owner.get(`/api/admin/owner/payments/${payment.id}`));
    assert.equal(later.changeNow.lostDays, 33, 'recalculated for the owner');
    const result = ok(await approve(payment.id, 'BOC UPGRADE-1'));
    assert.deepEqual([result.kind, result.lostDays], ['replace', 33]);
    const plan = await usage(m);
    assert.deepEqual([plan.planName, plan.renewal], ['Premium 3 months', null]);
    near(plan.endsAt, days(90));
  });

  test('time granted without a payment has days but no value', async () => {
    const m = await publishedMember('gifted@example.test', 'Gifty');
    ok(await owner.post(`/api/admin/owner/profiles/${m.profileId}/plan/grant`, { planId: 'starter_1m', reason: 'Testing a gift' }), 201);
    const change = option(await billing(m), 'premium_3m');
    assert.deepEqual([change.kind, change.lostDays, change.lostValues], ['upgrade', 30, []]);
  });

  test('refunding a waiting renewal removes only that renewal', async () => {
    const { m, second } = await running('Ruwani', 'starter_1m', 'starter_1m');
    const refunded = ok(await owner.post(`/api/admin/owner/payments/${second!.id}/refund`, { reason: 'duplicate_payment', consequence: 'end_plan' }));
    assert.deepEqual([refunded.renewalRemoved, refunded.planEnded], [true, false]);
    const plan = await usage(m);
    assert.deepEqual([plan.active, plan.renewal], [true, null]);
    near(plan.endsAt, days(5));
    assert.equal(option(await billing(m), 'starter_1m').kind, 'renewal', 'they can renew again');
  });

  test('refunding the current term starts the waiting renewal now, for its full length', async () => {
    const { m, first, second } = await running('Rasika', 'starter_1m', 'starter_1m');
    const refunded = ok(await owner.post(`/api/admin/owner/payments/${first.id}/refund`, { reason: 'mistaken_payment', consequence: 'end_plan' }));
    assert.deepEqual([refunded.renewalRemoved, refunded.planEnded], [false, true]);
    near(refunded.renewalEndsAt, days(30));
    const plan = await usage(m);
    assert.deepEqual([plan.active, plan.renewal], [true, null]);
    near(plan.endsAt, days(30));
    // The moved term still belongs to its payment.
    assert.equal(ok(await owner.post(`/api/admin/owner/payments/${second!.id}/refund`, { reason: 'mistaken_payment', consequence: 'end_plan' })).planEnded, true);
    assert.equal((await usage(m)).active, false);
  });

  test('a suspension moves both terms, and they still belong to their payments', async () => {
    const { m, second, result } = await running('Sujani', 'starter_1m', 'starter_1m');
    const before = await usage(m);
    await t.db.execute(sql`update profile set suspended_from = status, status = 'suspended', suspended_at = now() - interval '10 days', suspension_reason = 'test' where id = ${m.profileId}`);
    await t.db.execute(sql`select app.unsuspend_profile_now(${m.profileId})`);
    const after = await usage(m);
    near(after.endsAt, new Date(new Date(before.endsAt).getTime() + 10 * DAY), 'the current term');
    near(after.renewal.startsAt, new Date(new Date(result.startsAt).getTime() + 10 * DAY), 'the renewal starts later');
    near(after.renewal.endsAt, new Date(new Date(result.endsAt).getTime() + 10 * DAY), 'and ends later');
    assert.equal(after.endsAt, after.renewal.startsAt);
    const refunded = ok(await owner.post(`/api/admin/owner/payments/${second!.id}/refund`, { reason: 'duplicate_payment', consequence: 'end_plan' }));
    assert.equal(refunded.renewalRemoved, true);
    assert.equal((await usage(m)).active, true);
  });

  test('engaged or married, the owner ending the plan, and deleting the profile end both terms', async () => {
    const engaged = await running('Erandi', 'starter_1m', 'starter_1m');
    ok(await engaged.m.client.post(`/api/v1/profiles/${engaged.m.profileId}/engaged`, { confirmForfeit: true }));
    const revoked = await running('Ranmali', 'starter_1m', 'starter_1m');
    ok(await owner.post(`/api/admin/owner/profiles/${revoked.m.profileId}/plan/revoke`, { reason: 'PayPal dispute opened by the payer.' }));
    for (const { m } of [engaged, revoked]) {
      const plan = await usage(m);
      assert.deepEqual([plan.active, plan.renewal], [false, null]);
      assert.equal(await scalar<number>(sql`select count(*)::int as v from app.plan_terms(${m.profileId})`), 0);
    }
    const gone = await running('Gangani', 'starter_1m', 'starter_1m');
    await t.db.execute(sql`select app.erase_profile(${gone.m.profileId}, 'profile_deleted')`);
    assert.equal(await scalar<number>(sql`select count(*)::int as v from app.plan_terms(${gone.m.profileId})`), 0);
  });

  test('no expiry email while a renewal waits', async () => {
    const waiting = await running('Wasana', 'starter_1m', 'starter_1m');
    const ending = await running('Yasoda', 'starter_1m', null);
    await queueExpiryWarnings({ db: t.db });
    const mails = (profileId: string) =>
      scalar<number>(sql`select count(*)::int as v from notification_outbox n join entitlement_event e on n.event_key like 'plan.%' || e.id || '%' where e.profile_id = ${profileId}`);
    assert.deepEqual([await mails(waiting.m.profileId), await mails(ending.m.profileId)], [0, 1]);
  });

  test('members cannot ask about another profile, or read plan terms directly', async () => {
    const { m } = await running('Thilini', 'starter_1m', null);
    assert.equal((await m.client.get(`/api/v1/profiles/${amal.profileId}/plan`)).status, 404);
    for (const name of ['plan_terms(uuid)', 'current_plan_term(uuid)']) {
      assert.equal(await scalar<boolean>(sql`select has_function_privilege('fh_app', ${`app.${name}`}, 'execute') as v`), false, name);
    }
  });
});

describe('hold, correction and rejection (spec 9.3, M06)', () => {
  test('the owner can ask for a clearer receipt; the next one puts the payment back in review', async () => {
    const { openPayment } = await billing(gita);
    rejected(await owner.post(`/api/admin/owner/payments/${openPayment.id}/hold`, {}), 400, 'VALIDATION');
    const held = ok(await owner.post(`/api/admin/owner/payments/${openPayment.id}/hold`, { message: 'Please upload a receipt that shows the reference.' }));
    assert.equal(held.status, 'held');
    const waiting = ok(await owner.get('/api/admin/owner/payments?status=waiting')).payments as { id: string; status: string }[];
    assert.ok(waiting.some((p) => p.id === openPayment.id), 'held payments still need a decision');
    assert.ok(waiting.every((p) => p.status === 'pending_review' || p.status === 'held'));
    const seen = ok(await gita.client.get(`/api/v1/payments/${openPayment.id}`));
    assert.deepEqual([seen.status, seen.message], ['held', 'Please upload a receipt that shows the reference.']);
    assert.match(seen.instructions, /TEST ONLY/, 'the account details stay visible while it is open');
    assert.equal(ok(await uploadReceipt(gita, openPayment.id), 201).status, 'pending_review');
    const detail = ok(await owner.get(`/api/admin/owner/payments/${openPayment.id}`));
    assert.equal(detail.proofs.length, 2, 'the first receipt is kept');
    assert.equal(ok(await approve(openPayment.id, 'BOC 2026-10-29 FT4004')).status, 'approved');
    const keys = (await t.db.select({ key: notificationOutbox.eventKey }).from(notificationOutbox).where(eq(notificationOutbox.recipientUserId, held.payer.userId))).map((r) => r.key);
    assert.ok(keys.includes(`payment.held:${openPayment.id}:1`) && keys.includes(`payment.approved:${openPayment.id}`));
  });

  test('a rejection tells the member why; it cannot be approved, and they may start again instead', async () => {
    const payment = await paid(lahi, 'starter_1m');
    ok(await owner.post(`/api/admin/owner/payments/${payment.id}/reject`, { reason: 'The amount received was LKR 2,000, not LKR 3,000.' }));
    const seen = ok(await lahi.client.get(`/api/v1/payments/${payment.id}`));
    assert.deepEqual([seen.status, seen.message, seen.canResubmit], ['rejected', 'The amount received was LKR 2,000, not LKR 3,000.', true]);
    assert.match(seen.instructions, /TEST ONLY/, 'the account details stay while a new receipt is accepted');
    rejected(await approve(payment.id, 'BOC 2026-10-29 FT5005'), 409, 'ALREADY_DECIDED');
    const again = ok(await start(lahi, 'starter_1m'), 201);
    assert.notEqual(again.reference, payment.reference);
    // The newer order is the one that counts now.
    assert.deepEqual([(await seenPayment(lahi, payment.id)).canResubmit, (await seenPayment(lahi, payment.id)).instructions], [false, null]);
    rejected(await uploadReceipt(lahi, payment.id), 409, 'PAYMENT_CLOSED');
  });
});

const seenPayment = async (m: Member, id: string) => ok(await m.client.get(`/api/v1/payments/${id}`));
const reject = async (id: string) =>
  ok(await owner.post(`/api/admin/owner/payments/${id}/reject`, { reason: 'We could not find this transfer in our statement.' }));
const mailsLike = (key: string) => scalar<number>(sql`select count(*)::int as v from notification_outbox where event_key like ${key}`);

describe('a rejected order can be sent again (pricing v1.1)', () => {
  test('the same reference and price, even after a price change; each rejection tells the member', async () => {
    const m = await publishedMember('again@example.test', 'Again');
    const payment = await paid(m, 'premium_3m');
    const quoted = await seenPayment(m, payment.id);
    await reject(payment.id);
    ok(await owner.post('/api/admin/owner/plans/premium_3m/prices', { currency: 'LKR', amountMinor: 555000 }));
    const back = ok(await uploadReceipt(m, payment.id), 201);
    assert.deepEqual([back.status, back.reference, back.amountMinor, back.proofCount], ['pending_review', quoted.reference, quoted.amountMinor, 2]);
    ok(await owner.post('/api/admin/owner/plans/premium_3m/prices', { currency: 'LKR', amountMinor: 499000 }));
    await reject(payment.id);
    assert.equal(await mailsLike(`payment.rejected:${payment.id}%`), 2, 'a second rejection sends its own email');
    ok(await uploadReceipt(m, payment.id), 201);
    assert.equal(ok(await approve(payment.id, 'BOC AGAIN-1')).status, 'approved');
    assert.equal((await seenPayment(m, payment.id)).message, null, 'the old rejection note goes with the approval');
    assert.equal((await usage(m)).active, true);
  });

  test('only the payer can, and not once another order for it was approved', async () => {
    const m = await publishedMember('later@example.test', 'Later');
    const old = await paid(m, 'starter_1m');
    await reject(old.id);
    rejected(await uploadReceipt(amal, old.id), 404, 'NOT_FOUND');
    const next = await paid(m, 'starter_1m');
    ok(await approve(next.id, 'BOC AGAIN-2'));
    assert.equal((await seenPayment(m, old.id)).canResubmit, false);
    rejected(await uploadReceipt(m, old.id), 409, 'PAYMENT_CLOSED');
  });

  test('a renewal sent again after the plan ended does not bring the 72 hours back', async () => {
    const m = await publishedMember('nograce@example.test', 'Nograce');
    const endsAt = days(-1);
    await planEnding(m.profileId, endsAt);
    const payment = await paid(m, 'starter_1m');
    await t.db.update(paymentSubmission).set({ changeKind: 'renewal', proofSubmittedAt: new Date(endsAt.getTime() - 3_600_000) }).where(eq(paymentSubmission.id, payment.id));
    assert.deepEqual([(await usage(m)).active, (await usage(m)).inGrace], [true, true]);
    await reject(payment.id);
    assert.equal((await usage(m)).active, false);
    ok(await uploadReceipt(m, payment.id), 201);
    assert.equal((await usage(m)).active, false, 'the receipt counts from now, after the end');
    const [row] = await t.db.select().from(paymentSubmission).where(eq(paymentSubmission.id, payment.id));
    assert.ok(row!.proofSubmittedAt! > endsAt);
    assert.ok(Math.abs(new Date(ok(await approve(payment.id, 'BOC AGAIN-3')).startsAt).getTime() - Date.now()) < 60_000);
  });

  test('a rejected Boost can be sent again too', async () => {
    const m = await publishedMember('boostagain@example.test', 'Boostagain');
    const payment = ok(await m.client.post(`/api/v1/profiles/${m.profileId}/boosts`, { channel: 'lkr_bank_transfer', confirmRefundTerms: true, refundTermsVersion: REFUND_TERMS_VERSION }), 201);
    ok(await uploadReceipt(m, payment.id), 201);
    await reject(payment.id);
    assert.equal(ok(await uploadReceipt(m, payment.id), 201).status, 'pending_review');
    assert.equal(ok(await approve(payment.id, 'BOC AGAIN-4')).status, 'approved');
  });
});

describe('country of residence (owner, 25 Dec 2026: declared, then confirmed at the first payment review)', () => {
  const confirm = async (m: Member, country: string, note?: string) =>
    owner.post(`/api/admin/owner/members/${await userIdOf(m)}/residence`, { country, ...(note ? { note } : {}) });
  const change = (m: Member, country: string) => m.client.post('/api/v1/residence/change', { country, reason: 'I moved for work.' });

  test('no request can choose a country or a currency', async () => {
    const m = await publishedMember('nochoice@example.test', 'Nochoice');
    for (const extra of [{ residenceCountry: 'GB' }, { country: 'GB' }, { currency: 'USD' }, { residenceCountry: 'GB', channel: 'wise' }]) {
      rejected(await start(m, 'starter_1m', extra), 400, 'VALIDATION');
      rejected(await m.client.post(`/api/v1/profiles/${m.profileId}/boosts`, { channel: 'lkr_bank_transfer', confirmRefundTerms: true, refundTermsVersion: REFUND_TERMS_VERSION, ...extra }), 400, 'VALIDATION');
    }
    rejected(await start(m, 'starter_1m', { channel: 'wise' }), 400, 'CHANNEL_CURRENCY');
    assert.equal(ok(await start(m, 'starter_1m'), 201).currency, 'LKR');
  });

  test('an account from before the question answers it once, before its next payment', async () => {
    const m = await publishedMember('askonce@example.test', 'Askonce');
    await livesIn(m, null);
    assert.equal((await billing(m)).residence, null);
    rejected(await start(m, 'starter_1m'), 409, 'RESIDENCE_NEEDED');
    rejected(await change(m, 'GB'), 409, 'RESIDENCE_NEEDED');
    rejected(await m.client.put('/api/v1/residence', { country: 'Sri Lanka' }), 400, 'VALIDATION');
    assert.deepEqual(ok(await m.client.put('/api/v1/residence', { country: 'GB' })), { country: 'GB', status: 'declared', requestedCountry: null, requestedAt: null, declineReason: null });
    rejected(await m.client.put('/api/v1/residence', { country: 'LK' }), 409, 'RESIDENCE_DECLARED');
    assert.equal(ok(await start(m, 'starter_1m', { channel: 'wise' }), 201).currency, 'USD');
  });

  test('no approval before the country is confirmed, or in the wrong currency', async () => {
    const m = await publishedMember('confirmme@example.test', 'Confirmme');
    const payment = await paid(m, 'starter_1m');
    rejected(await approveOnly(payment.id, 'BOC RES-1'), 409, 'RESIDENCE_UNCONFIRMED');
    rejected(await reviewer.post(`/api/admin/owner/members/${await userIdOf(m)}/residence`, { country: 'LK' }), 403, 'FORBIDDEN');

    // The owner finds they live in the UK: this LKR order can never be approved, nor sent again.
    const saved = ok(await confirm(m, 'GB', 'Transfer came from a UK bank'));
    assert.deepEqual([saved.country, saved.status, saved.note, saved.confirmedBy !== null], ['GB', 'confirmed', 'Transfer came from a UK bank', true]);
    rejected(await approveOnly(payment.id, 'BOC RES-1'), 409, 'RESIDENCE_CURRENCY');
    await reject(payment.id);
    assert.equal((await seenPayment(m, payment.id)).canResubmit, false);
    rejected(await uploadReceipt(m, payment.id), 409, 'PAYMENT_CLOSED');
    assert.equal((await usage(m)).active, false);

    const right = await paid(m, 'starter_1m', { channel: 'wise' });
    assert.equal(ok(await approveOnly(right.id, 'WISE RES-1')).status, 'approved', 'confirmed once, for later payments too');
    assert.equal(await mailsLike(`residence.confirmed:${await userIdOf(m)}:%`), 1, 'the member hears that it changed');
    assert.deepEqual((await billing(m)).residence, { country: 'GB', status: 'confirmed', requestedCountry: null, requestedAt: null, declineReason: null }, 'the note is the owner’s own');
    assert.deepEqual(await auditActions(await userIdOf(m)).then((a) => a.filter((x) => x.startsWith('residence'))), ['residence.confirmed']);
  });

  test('a change is asked for with a reason, stops payments while it waits, and the owner decides', async () => {
    const m = await publishedMember('mover@example.test', 'Mover');
    const payment = await paid(m, 'starter_1m');
    ok(await confirm(m, 'LK'));
    rejected(await m.client.post('/api/v1/residence/change', { country: 'GB', reason: 'no' }), 400, 'VALIDATION');
    rejected(await change(m, 'LK'), 400, 'RESIDENCE_SAME');
    const asked = ok(await change(m, 'GB'), 201);
    assert.deepEqual([asked.country, asked.status, asked.requestedCountry], ['LK', 'change_requested', 'GB'], 'the stored country stays');
    rejected(await change(m, 'FR'), 409, 'RESIDENCE_CHANGE_WAITING');
    rejected(await approveOnly(payment.id, 'BOC RES-2'), 409, 'RESIDENCE_UNCONFIRMED');
    rejected(await m.client.post(`/api/v1/profiles/${m.profileId}/boosts`, { channel: 'lkr_bank_transfer', confirmRefundTerms: true, refundTermsVersion: REFUND_TERMS_VERSION }), 409, 'RESIDENCE_CHANGE_WAITING');

    const { requests } = ok(await owner.get('/api/admin/owner/residence-requests'));
    const userId = await userIdOf(m);
    assert.equal(requests.find((r: { userId: string }) => r.userId === userId).residence.requestReason, 'I moved for work.');
    rejected(await reviewer.get('/api/admin/owner/residence-requests'), 403, 'FORBIDDEN');
    const declined = ok(await owner.post(`/api/admin/owner/members/${userId}/residence/decline`, { reason: 'Your transfers still come from Colombo.' }));
    assert.deepEqual([declined.country, declined.status], ['LK', 'confirmed']);
    assert.equal((await billing(m)).residence.declineReason, 'Your transfers still come from Colombo.');
    rejected(await owner.post(`/api/admin/owner/members/${userId}/residence/decline`, { reason: 'Again and again' }), 409, 'NO_REQUEST');
    assert.equal(ok(await approveOnly(payment.id, 'BOC RES-2')).status, 'approved');

    ok(await change(m, 'GB'), 201);
    ok(await confirm(m, 'GB'));
    const { residence, currentPlan } = await billing(m);
    assert.deepEqual([residence.country, residence.status, residence.declineReason], ['GB', 'confirmed', null]);
    assert.equal((await usage(m)).active, true, `a running plan stays (${currentPlan})`);
    assert.deepEqual([await mailsLike(`residence.declined:${userId}:%`), await mailsLike(`residence.confirmed:${userId}:%`)], [1, 1]);
    const sent = await t.db.select().from(notificationOutbox).where(and(eq(notificationOutbox.recipientUserId, userId), inArray(notificationOutbox.template, ['residence_confirmed', 'residence_declined', 'payment_rejected'])));
    assert.equal(sent.length, 2);
  });

  test('PayPal is switched on only after the owner confirms the account; new details need it again', async () => {
    const path = '/api/admin/owner/payment-settings/paypal';
    const details = { enabled: true, instructions: 'TEST ONLY - PayPal test@example.test' };
    rejected(await owner.put(path, details), 409, 'PAYPAL_UNCONFIRMED');
    rejected(await owner.put(path, { ...details, accountConfirmed: { note: 'ok' } }), 400, 'VALIDATION');
    const on = ok(await owner.put(path, { ...details, accountConfirmed: { note: 'Business account, terms read' } }));
    assert.deepEqual([on.enabled, on.accountConfirmedNote, on.accountConfirmedAt !== null], [true, 'Business account, terms read', true]);
    const [row] = await t.db.select().from(paymentChannelSetting).where(eq(paymentChannelSetting.channel, 'paypal'));
    assert.ok(row!.accountConfirmedByUserId, 'who confirmed it is kept');
    rejected(await owner.put(path, { ...details, instructions: 'TEST ONLY - PayPal other@example.test' }), 409, 'PAYPAL_UNCONFIRMED');
    assert.equal(ok(await owner.put(path, { ...details, enabled: false })).enabled, false);
    assert.equal(ok(await owner.put(path, details)).enabled, true, 'the same details keep their confirmation');
    ok(await owner.put(path, { ...details, enabled: false }));
  });
});

describe('the backup reviewer and money (pricing v1.1, pr-8)', () => {
  test('refused on every payment address with a real order, a real member and valid input; nothing changes', async () => {
    const m = await publishedMember('notyours@example.test', 'Notyours');
    const plan = await paid(m, 'premium_3m');
    const boost = ok(await m.client.post(`/api/v1/profiles/${m.profileId}/boosts`, { channel: 'lkr_bank_transfer', confirmRefundTerms: true, refundTermsVersion: REFUND_TERMS_VERSION }), 201);
    ok(await uploadReceipt(m, boost.id), 201);
    const userId = await userIdOf(m);
    ok(await m.client.post('/api/v1/residence/change', { country: 'GB', reason: 'I moved for work.' }), 201);
    const proof = await scalar<string>(sql`select id as v from payment_proof where payment_id = ${plan.id}`);
    const promotion = ok(await owner.post(`/api/admin/owner/profiles/${m.profileId}/feature`, {}), 201);
    const about = { mine: m.profileId, plan: plan.id, member: userId, proof, promotion: promotion.id };
    const valid: Record<string, unknown> = {
      'POST /owner/plans': { id: 'mine', name: 'Mine', tier: 'starter', level: 1, termDays: 30, dailyRequestCap: 5, prices: { LKR: 1 } },
      'PATCH /owner/plans/:id': { name: 'Renamed' },
      'POST /owner/plans/:id/prices': { currency: 'LKR', amountMinor: 1 },
      'PUT /owner/payment-settings/:id': { enabled: true, instructions: 'TEST ONLY - the reviewer’s own account' },
      'PUT /owner/operations/:id': { enabled: false },
      'POST /owner/payments/:id/approve': { settlementRef: 'BOC MINE-1' },
      'POST /owner/payments/:id/reject': { reason: 'Not in the statement.' },
      'POST /owner/payments/:id/hold': { message: 'Please send a clearer picture.' },
      'POST /owner/payments/:id/refund': { reason: 'mistaken_payment', consequence: 'end_plan', settlementRef: 'BOC MINE-1' },
      'PATCH /owner/payments/:id': { ownerNote: 'Seen by the reviewer' },
      'POST /owner/payments/:id/settlement': { settlementRef: 'BOC MINE-2', reason: 'Wrong line' },
      'POST /owner/members/:id/residence': { country: 'GB' },
      'POST /owner/members/:id/residence/decline': { reason: 'Not proven enough.' },
      'POST /owner/profiles/:id/plan/grant': { planId: 'premium_6m', reason: 'A present' },
      'POST /owner/profiles/:id/plan/revoke': { reason: 'Not a present' },
      'PUT /owner/product-prices/:id/:id': { amountMinor: 1, durationHours: 24 },
      'POST /owner/profiles/:id/feature': {},
      'POST /owner/promotions/:id/end': {},
    };
    const ids: [RegExp, string[]][] = [
      [/\/plans\//, ['starter_1m']], [/\/payment-settings\//, ['lkr_bank_transfer']], [/\/operations\//, ['signups_paused']], [/\/proofs\//, [about.plan, about.proof]],
      [/\/payments\//, [about.plan]], [/\/members\//, [about.member]], [/\/profiles\//, [about.mine]], [/\/product-prices\//, ['boost', 'LKR']], [/\/promotions\//, [about.promotion]],
    ];
    const state = () => scalar<unknown>(sql`
      select jsonb_build_array(
        (select jsonb_agg(to_jsonb(p) order by id) from plan p), (select jsonb_agg(to_jsonb(p) order by id) from price_version p),
        (select jsonb_agg(to_jsonb(p) order by id) from product_price_version p), (select jsonb_agg(to_jsonb(p) order by channel) from payment_channel_setting p),
        (select jsonb_agg(to_jsonb(p) order by id) from payment_submission p), (select jsonb_agg(to_jsonb(p) order by id) from payment_proof p),
        (select jsonb_agg(to_jsonb(p) order by seq) from entitlement_event p), (select jsonb_agg(to_jsonb(p) order by id) from profile_promotion p),
        (select jsonb_agg(to_jsonb(p) order by user_id) from member_account p)) as v`);
    const before = await state();
    const money = ADMIN_ROUTES.map((route) => ({ method: route.method, path: route.path.source.replace(/^\^|\$$/g, '').replaceAll('\\/', '/').replaceAll('[^/]+', ':id') })).filter((r) => r.path.startsWith('/owner/'));
    assert.ok(money.length >= 28, `${money.length} addresses`);
    for (const { method, path } of money) {
      const body = valid[`${method} ${path}`];
      assert.ok(body || method === 'GET' || method === 'DELETE', `${method} ${path} needs a valid example here`);
      const real = [...(ids.find(([match]) => match.test(path))?.[1] ?? [])];
      const res = await reviewer.request(method, path.replace(/:id/g, () => real.shift()!), body);
      rejected(res, 403, 'FORBIDDEN');
      assert.deepEqual(Object.keys(res.body).sort(), ['code', 'message'], `${method} ${path} tells nothing more`);
    }
    assert.deepEqual(await state(), before, 'nothing changed');

    // The screens the backup reviewer does have say nothing about money.
    const overview = ok(await reviewer.get('/api/admin/overview'));
    const seen = ok(await reviewer.get(`/api/admin/members/${userId}`));
    assert.deepEqual(Object.keys(overview.queues).filter((name) => /payment|residence/.test(name)), []);
    assert.ok(!JSON.stringify(seen).includes(plan.reference) && !JSON.stringify(seen).includes('premium_3m'), 'no order and no plan on the member’s page');
    assert.equal((ok(await reviewer.get(`/api/admin/members?q=${plan.reference}`)).members ?? []).length, 0, 'a reference finds nobody');
  });
});

describe('refunds (section 9: duplicate, mistaken or our failure only)', () => {
  test('refunding an approved payment can end its plan, with the reason on record', async () => {
    const [{ id }] = (await t.db.select({ id: paymentSubmission.id }).from(paymentSubmission).where(and(eq(paymentSubmission.profileId, esha.profileId), eq(paymentSubmission.status, 'approved')))) as [{ id: string }];
    rejected(await owner.post(`/api/admin/owner/payments/${id}/refund`, { reason: 'changed_mind', consequence: 'end_plan' }), 400, 'VALIDATION');
    const refunded = ok(await owner.post(`/api/admin/owner/payments/${id}/refund`, { reason: 'mistaken_payment', consequence: 'end_plan' }));
    assert.deepEqual([refunded.status, refunded.refundReason, refunded.planEnded], ['refunded', 'mistaken_payment', true]);
    assert.equal((await usage(esha)).active, false);
    rejected(await owner.post(`/api/admin/owner/payments/${id}/refund`, { reason: 'mistaken_payment', consequence: 'end_plan' }), 409, 'NOT_REFUNDABLE');
    assert.deepEqual((await auditActions(id)).slice(-1), ['payment.refunded']);
  });

  test('a duplicate payment that was never approved is refunded against its statement line; the plan stays', async () => {
    const duplicate = await paid(lahi, 'starter_1m');
    const first = await scalar<string>(sql`select id::text as v from payment_submission where profile_id = ${lahi.profileId} and status = 'pending_review'`);
    assert.equal(first, duplicate.id);
    rejected(await owner.post(`/api/admin/owner/payments/${duplicate.id}/refund`, { reason: 'duplicate_payment', consequence: 'keep_plan' }), 400, 'SETTLEMENT_REQUIRED');
    const refunded = ok(
      await owner.post(`/api/admin/owner/payments/${duplicate.id}/refund`, { reason: 'duplicate_payment', consequence: 'keep_plan', settlementRef: 'BOC 2026-10-29 FT6006' }),
    );
    assert.deepEqual([refunded.status, refunded.settlementRef, refunded.planEnded], ['refunded', 'BOC 2026-10-29 FT6006', false]);
  });
});

describe('manual grant and revoke (compensation, disputes, suspension)', () => {
  test('the owner can grant a plan without a payment and end one, always with a reason', async () => {
    const path = `/api/admin/owner/profiles/${esha.profileId}/plan`;
    rejected(await owner.post(`${path}/grant`, { planId: 'premium_3m' }), 400, 'VALIDATION');
    const granted = ok(await owner.post(`${path}/grant`, { planId: 'premium_3m', days: 10, reason: 'Our failure: the payment page was down for a day.' }), 201);
    assert.equal(granted.current.planName, 'Premium 3 months');
    assert.ok(Math.abs(new Date(granted.current.endsAt).getTime() - days(10).getTime()) < 60_000);
    assert.equal((await usage(esha)).active, true);
    ok(await owner.post(`${path}/revoke`, { reason: 'PayPal dispute opened by the payer.' }));
    assert.equal((await usage(esha)).active, false);
    rejected(await owner.post(`${path}/revoke`, { reason: 'PayPal dispute opened by the payer.' }), 409, 'PLAN_NOT_ACTIVE');
    const history = ok(await owner.get(path));
    assert.deepEqual(history.entitlements.slice(0, 3).map((e: { kind: string }) => e.kind), ['revoke', 'grant', 'refund']);
    assert.equal(history.entitlements[0].reason, 'PayPal dispute opened by the payer.');
    const actions = (
      await t.db
        .select({ action: auditEvent.action })
        .from(auditEvent)
        .where(and(sql`${auditEvent.metadata} ->> 'profileId' = ${esha.profileId}`, inArray(auditEvent.action, ['plan.granted', 'plan.revoked'])))
        .orderBy(auditEvent.seq)
    ).map((a) => a.action);
    assert.deepEqual(actions, ['plan.granted', 'plan.revoked']);
  });
});

describe('owner record keeping', () => {
  test('notes and statement-line corrections are audited; a payment with a receipt cannot be deleted', async () => {
    const { history } = await billing(gita);
    const id = history[0].id;
    const noted = ok(await owner.patch(`/api/admin/owner/payments/${id}`, { ownerNote: 'Matched on the 29 Oct statement, line 14.' }));
    assert.equal(noted.ownerNote, 'Matched on the 29 Oct statement, line 14.');
    rejected(await owner.post(`/api/admin/owner/payments/${id}/settlement`, { settlementRef: 'BOC 2026-10-29 FT1001', reason: 'Typed the wrong line' }), 409, 'SETTLEMENT_USED');
    const corrected = ok(await owner.post(`/api/admin/owner/payments/${id}/settlement`, { settlementRef: 'BOC 2026-10-29 FT4005', reason: 'Typed the wrong line' }));
    assert.equal(corrected.settlementRef, 'BOC 2026-10-29 FT4005');
    const [logged] = await t.db.select().from(auditEvent).where(and(eq(auditEvent.entityId, id), eq(auditEvent.action, 'payment.settlement_corrected')));
    assert.deepEqual(logged?.metadata, { before: 'BOC 2026-10-29 FT4004', after: 'BOC 2026-10-29 FT4005' });
    rejected(await owner.delete(`/api/admin/owner/payments/${id}`), 409, 'PAYMENT_HAS_EVIDENCE');
    const fresh = ok(await start(lahi, 'starter_1m'), 201);
    rejected(await owner.post(`/api/admin/owner/payments/${fresh.id}/settlement`, { settlementRef: 'BOC X1', reason: 'Not approved yet' }), 409, 'NO_SETTLEMENT');
  });
});

describe('takeover keeps the paid plan (section 5)', () => {
  test('the candidate keeps the paid time; the manager loses access and their unsent payment stops', async () => {
    const manager = await verifiedClient('sunil@example.test', 'Sunil');
    const created = ok(await manager.post('/api/v1/profiles', { management: 'manager', relationship: 'father', authorityDeclared: true }), 201);
    ok(await manager.patch(`/api/v1/profiles/${created.id}`, { version: created.version, ...base, displayName: 'Nimali', gender: 'woman', birthDate: '1997-07-07', heightCm: 158 }));
    ok(await manager.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'phone', value: nextPhone() }), 201);
    ok(await manager.post(`/api/v1/profiles/${created.id}/publish`));
    const managed: Member = { client: manager, profileId: created.id };

    const payment = await paid(managed, 'starter_1m');
    const approved = ok(await approve(payment.id, 'BOC 2026-10-29 FT7007'));
    const unsent = ok(await start(managed, 'premium_3m', { confirmLostDays: true }), 201);

    ok(await manager.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'email', value: 'nimali@example.test' }), 201);
    ok(await manager.post(`/api/v1/profiles/${created.id}/invitations`, { channel: 'email', contact: 'nimali@example.test' }), 201);
    const token = latestInvitationToken(t.outbox, 'nimali@example.test');
    ok(await t.client().post('/api/v1/invitations/code', { token }));
    const code = latestCode(t.outbox, 'nimali@example.test');
    const candidate = await t.client().signIn('nimali@example.test', 'Nimali');
    ok(await candidate.post('/api/v1/invitations/accept', { token, code }));
    // Removing the manager: they are out at once and the profile pauses; it is the candidate's, for free, once their own
    // checks are approved (pricing v1.1; takeover.test.ts).
    const removed = ok(await candidate.post(`/api/v1/profiles/${created.id}/take-over`));
    assert.deepEqual([removed.management, removed.status, removed.me.canEdit, removed.manager], ['manager', 'paused', false, null]);
    rejected(await manager.get(`/api/v1/profiles/${created.id}/billing`), 404, 'NOT_FOUND');
    const stopped = ok(await manager.get(`/api/v1/payments/${unsent.id}`));
    assert.equal(stopped.status, 'cancelled');
    rejected(await uploadReceipt(manager, unsent.id), 409, 'PAYMENT_CLOSED');

    const own: Member = { client: candidate, profileId: created.id };
    const plan = await usage(own);
    assert.deepEqual([plan.active, plan.planName], [true, 'Starter']);
    assert.equal(new Date(plan.endsAt).getTime(), new Date(approved.endsAt).getTime(), 'the same end date');
    const overview = await billing(own);
    assert.deepEqual(overview.history, [], 'the manager’s payments stay with the manager');
    assert.equal(overview.openPayment, null);
    assert.deepEqual(Object.keys(overview.ownership).sort(), ['reason', 'requestId', 'requestedAt'], 'no price');
    assert.equal((await candidate.post(`/api/v1/profiles/${created.id}/ownership-payments`)).status, 404);

    ok(await candidate.verifyPhone(nextPhone()));
    const submitted = ok(await candidate.sendDocument(), 201);
    ok(await reviewer.post(`/api/admin/staff/verification/${submitted.id}/decision`, { decision: 'approved' }));
    const mine = ok(await candidate.get(`/api/v1/profiles/${created.id}`));
    assert.deepEqual([mine.management, mine.status, mine.me.canEdit], ['self', 'paused', true]);
    assert.equal((await billing(own)).ownership, null, 'the request is approved');
    assert.equal((await usage(own)).active, true, 'the plan time carries over');
    ok(await start(own, 'premium_3m', { confirmLostDays: true }), 201);
  });

  test('withdrawing consent: hidden at once, sent requests withdrawn, connections end after the grace; ownership brings it back', async () => {
    const mother = await verifiedClient('padma@example.test', 'Padma');
    const created = ok(await mother.post('/api/v1/profiles', { management: 'manager', relationship: 'mother', authorityDeclared: true }), 201);
    ok(await mother.patch(`/api/v1/profiles/${created.id}`, { version: created.version, ...base, displayName: 'Ruvi', gender: 'woman', birthDate: '1996-06-06', heightCm: 159 }));
    ok(await mother.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'phone', value: nextPhone() }), 201);
    ok(await mother.post(`/api/v1/profiles/${created.id}/publish`));
    const ruvi: Member = { client: mother, profileId: created.id };
    ok(await approve((await paid(ruvi, 'starter_1m')).id, 'BOC CONSENT-1'));
    const kasun = await publishedMember('kasun@example.test', 'Kasun', { gender: 'man', heightCm: 176 });
    ok(await approve((await paid(kasun, 'starter_1m')).id, 'BOC CONSENT-2'));
    const lahiru = await publishedMember('lahiru@example.test', 'Lahiru', { gender: 'man', heightCm: 174 });
    const toRuvi = ok(await sendRequest(kasun, ruvi), 201);
    ok(await mother.post(`/api/v1/interests/${toRuvi.id}/accept`));
    const sent = ok(await sendRequest(ruvi, lahiru), 201);

    ok(await mother.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'email', value: 'ruvi@example.test' }), 201);
    ok(await mother.post(`/api/v1/profiles/${created.id}/invitations`, { channel: 'email', contact: 'ruvi@example.test' }), 201);
    const token = latestInvitationToken(t.outbox, 'ruvi@example.test');
    ok(await t.client().post('/api/v1/invitations/code', { token }));
    const code = latestCode(t.outbox, 'ruvi@example.test');
    const candidate = await t.client().signIn('ruvi@example.test', 'Ruvi');
    ok(await candidate.post('/api/v1/invitations/accept', { token, code }));

    assert.equal(ok(await candidate.post(`/api/v1/profiles/${created.id}/withdraw-consent`)).status, 'paused');
    assert.equal(await scalar<string>(sql`select status::text as v from interest where id = ${sent.id}`), 'withdrawn');
    const live = sql`select count(*)::int as v from connection where ended_at is null and ${created.id} in (profile_low, profile_high)`;
    assert.equal(await scalar<number>(sql`select app.end_withdrawn_connections() as v`), 0, 'within the grace');
    assert.equal(await scalar<number>(live), 1);
    await t.db.execute(sql`update profile set candidate_objection_at = now() - interval '8 days' where id = ${created.id}`);
    assert.equal(await scalar<number>(sql`select app.end_withdrawn_connections() as v`), 1);
    assert.equal(await scalar<number>(live), 0);
    assert.equal(await scalar<string>(sql`select end_reason::text as v from connection where ${created.id} in (profile_low, profile_high)`), 'candidate_takedown');

    rejected(await candidate.post(`/api/v1/profiles/${created.id}/restore-consent`), 409, 'OWNERSHIP_REQUEST_NEEDED');
    rejected(await mother.post(`/api/v1/profiles/${created.id}/ownership-request`), 403, 'NOT_ALLOWED');
    ok(await candidate.post(`/api/v1/profiles/${created.id}/ownership-request`), 201);
    const own: Member = { client: candidate, profileId: created.id };
    assert.equal((await billing(own)).ownership.reason, 'consent_withdrawn');
    ok(await candidate.verifyPhone(nextPhone()));
    const submitted = ok(await candidate.sendDocument(), 201);
    ok(await reviewer.post(`/api/admin/staff/verification/${submitted.id}/decision`, { decision: 'approved' }));
    const mine = ok(await candidate.get(`/api/v1/profiles/${created.id}`));
    assert.deepEqual([mine.management, mine.candidate.objectedAt, mine.manager], ['self', null, null]);
    rejected(await mother.get(`/api/v1/profiles/${created.id}`), 404, 'NOT_FOUND');
  });
});

describe('expiry warnings and email (section 3, spec 12.3)', () => {
  let rina: Member;
  let sena: Member;
  let tara: Member;

  test('warnings are queued once per stage, for everyone running the profile', async () => {
    rina = await publishedMember('rina@example.test', 'Rina');
    sena = await publishedMember('sena@example.test', 'Sena');
    tara = await publishedMember('tara@example.test', 'Tara');
    await planEnding(rina.profileId, days(5));
    await planEnding(sena.profileId, new Date(Date.now() + 12 * 3_600_000));
    await planEnding(tara.profileId, days(-1));
    const first = await queueExpiryWarnings({ db: t.db });
    assert.ok(first.queued >= 3);
    assert.deepEqual(await queueExpiryWarnings({ db: t.db }), { queued: 0 }, 'a second run adds nothing');

    const rows = await t.db
      .select({ key: notificationOutbox.eventKey, template: notificationOutbox.template, payload: notificationOutbox.payload })
      .from(notificationOutbox)
      .where(sql`${notificationOutbox.eventKey} like 'plan.%'`);
    const stageOf = async (m: Member) => {
      const [e] = await t.db.select({ id: entitlementEvent.id }).from(entitlementEvent).where(eq(entitlementEvent.profileId, m.profileId));
      return rows.filter((r) => r.key.includes(e!.id)).map((r) => [r.key.split(':')[0], r.template]);
    };
    assert.deepEqual(await stageOf(rina), [['plan.week', 'plan_expiring']]);
    assert.deepEqual(await stageOf(sena), [['plan.last_day', 'plan_expiring']]);
    assert.deepEqual(await stageOf(tara), [['plan.ended', 'plan_ended']]);
  });

  test('queued emails are sent once, with the event key for idempotency; accounts without email are skipped', async () => {
    const [phoneOnly] = await t.db
      .insert(user)
      .values({ id: 'phone-only-user', name: '', email: '94770000999@phone.favoritehearts.invalid', emailVerified: false })
      .returning();
    await t.db.insert(notificationOutbox).values({ eventKey: 'test.phone-only', recipientUserId: phoneOnly!.id, channel: 'email', template: 'plan_ended', payload: { endsAt: new Date().toISOString() } });

    const sent: EmailMessage[] = [];
    const messenger: Messenger = { smsEnabled: false, sendEmail: async (m) => void sent.push(m), sendSms: async () => undefined };
    const result = await sendNotifications({ db: t.db, messenger, config: t.deps.config }, 500);
    assert.equal(result.failed, 0);
    assert.equal(result.skipped, 1);
    assert.equal(result.sent, sent.length);
    const warning = sent.find((m) => m.to === 'rina@example.test')!;
    assert.match(warning.subject, /^Your plan ends on /);
    assert.match(warning.text, /no longer see the contact details or social handles of anyone, including your connections/);
    assert.match(warning.text, /\(Sri Lanka time\)/);
    assert.ok(warning.idempotencyKey?.startsWith('plan.week:'));
    const approvals = sent.filter((m) => m.to === 'chathu@example.test' && m.subject === 'Your plan is active').map((m) => m.text);
    assert.equal(approvals.length, 2);
    assert.ok(approvals.some((text) => /Starter is now active for Chathu until /.test(text)));
    assert.ok(approvals.some((text) => /Premium 3 months is now active for Chathu until /.test(text)));
    const rejection = sent.find((m) => m.to === 'lahi@example.test' && m.subject === 'We could not confirm your payment')!;
    assert.match(rejection.text, /Reason: The amount received was LKR 2,000, not LKR 3,000\./);
    assert.ok(!sent.some((m) => m.to.endsWith('.invalid')));
    const [skipped] = await t.db.select().from(notificationOutbox).where(eq(notificationOutbox.eventKey, 'test.phone-only'));
    assert.equal(skipped?.status, 'cancelled');
    assert.deepEqual(await sendNotifications({ db: t.db, messenger, config: t.deps.config }, 500), { sent: 0, failed: 0, skipped: 0 });
  });

  test('a failed send is retried, and given up after five attempts', async () => {
    await t.db.insert(notificationOutbox).values({ eventKey: 'test.retry', recipientUserId: (await t.db.select().from(user).where(eq(user.email, 'rina@example.test')))[0]!.id, channel: 'email', template: 'plan_ended', payload: { endsAt: new Date().toISOString() } });
    const failing: Messenger = { smsEnabled: false, sendEmail: async () => { throw new Error('Resend is unreachable'); }, sendSms: async () => undefined };
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      assert.deepEqual(await sendNotifications({ db: t.db, messenger: failing, config: t.deps.config }), { sent: 0, failed: 1, skipped: 0 });
      const [row] = await t.db.select().from(notificationOutbox).where(eq(notificationOutbox.eventKey, 'test.retry'));
      assert.deepEqual([row?.attempts, row?.status], [attempt, attempt < 5 ? 'queued' : 'failed']);
    }
    assert.deepEqual(await sendNotifications({ db: t.db, messenger: failing, config: t.deps.config }), { sent: 0, failed: 0, skipped: 0 });
  });
});

describe('Turnstile bot check on the server (D7)', () => {
  test('once a secret is set, sign-up, log-in and code endpoints need a valid token', async () => {
    const checked: string[] = [];
    const guarded = await createTestApp({ turnstile: { verify: async (token) => (checked.push(token), token === 'valid-token') } });
    const client = guarded.client();
    const sendCode = () => client.post('/api/auth/member/sign-up', { name: 'Tina', email: 'tina@example.test', password: TEST_PASSWORD, residenceCountry: 'LK', consent: true });
    rejected(await sendCode(), 403, 'CAPTCHA_REQUIRED');
    client.headers['x-captcha-response'] = 'forged';
    rejected(await sendCode(), 403, 'CAPTCHA_FAILED');
    assert.equal(guarded.outbox.emails.length, 0, 'no code was sent');
    client.headers['x-captcha-response'] = 'valid-token';
    ok(await sendCode());
    assert.equal(guarded.outbox.emails.length, 1);
    assert.deepEqual(checked, ['forged', 'valid-token']);

    const bare = guarded.client();
    rejected(await bare.post('/api/auth/sign-in/email', { email: 'owner@example.test', password: 'x'.repeat(12) }), 403, 'CAPTCHA_REQUIRED');
    rejected(await bare.post('/api/auth/phone-number/send-otp', { phoneNumber: '+94771234567' }), 403, 'CAPTCHA_REQUIRED');
    rejected(await bare.post('/api/v1/invitations/code', { token: 'x'.repeat(43) }), 403, 'CAPTCHA_REQUIRED');
    // Everything else works without a token.
    ok(await bare.get('/api/v1/plans'));
  });
});

describe('Boost and Featured (owner, 2 Dec 2026)', () => {
  const boost = (m: Member, extra: Record<string, unknown> = {}) =>
    m.client.post(`/api/v1/profiles/${m.profileId}/boosts`, { channel: 'lkr_bank_transfer', confirmRefundTerms: true, refundTermsVersion: REFUND_TERMS_VERSION, ...extra });

  test('a Boost is paid like a plan, approved once by the owner, and runs for the hours quoted', async () => {
    const m = await publishedMember('boost@example.test', 'Boosty');
    const before = (await billing(m)).boost;
    assert.deepEqual(before.prices, [{ currency: 'LKR', amountMinor: 69900, durationHours: 168 }, { currency: 'USD', amountMinor: 500, durationHours: 168 }]);
    assert.deepEqual([before.blocked, before.promotions, before.openPayment], [null, [], null]);

    const payment = ok(await boost(m), 201);
    assert.deepEqual([payment.product, payment.amountMinor, payment.durationHours, payment.planId], ['boost', 69900, 168, null]);
    assert.equal(ok(await boost(m), 201).id, payment.id, 'the same choice again returns the open payment');
    // A plan payment can be open at the same time: one open payment per product.
    const plan = ok(await start(m, 'starter_1m'), 201);
    assert.notEqual(plan.id, payment.id);
    const overview = await billing(m);
    assert.deepEqual([overview.openPayment.id, overview.boost.openPayment.id], [plan.id, payment.id]);

    ok(await uploadReceipt(m, payment.id), 201);
    // The owner's payment screen: the plan rules speak about the plan payment only, so they cannot block a Boost.
    const boostDetail = ok(await owner.get(`/api/admin/owner/payments/${payment.id}`));
    assert.deepEqual([boostDetail.product, boostDetail.status, boostDetail.changeNow], ['boost', 'pending_review', null]);
    const planDetail = ok(await owner.get(`/api/admin/owner/payments/${plan.id}`));
    assert.deepEqual([planDetail.product, planDetail.changeNow.kind], ['plan', 'new']);
    const approved = ok(await approve(payment.id, 'BOC BOOST-1'));
    assert.equal(approved.status, 'approved');
    assert.equal(new Date(approved.endsAt).getTime() - new Date(approved.startsAt).getTime(), 168 * 3_600_000);
    assert.equal(ok(await approve(payment.id, 'BOC BOOST-1')).status, 'already_approved', 'a second click changes nothing');
    assert.equal(await scalar<string>(sql`select app.profile_tier(${m.profileId}) as v`), 'boosted');
    const after = (await billing(m)).boost;
    assert.deepEqual([after.blocked, after.promotions.length, after.promotions[0].source], [null, 1, 'paid'], 'one more may wait (boosts.test.ts)');
    assert.equal((await usage(m)).active, false, 'a Boost is not a plan');
  });

  test('a refunded Boost stops at once; only a published, verified profile can buy one', async () => {
    const m = await publishedMember('boost-refund@example.test', 'Refundy');
    const payment = ok(await boost(m), 201);
    ok(await uploadReceipt(m, payment.id), 201);
    ok(await approve(payment.id, 'BOC BOOST-2'));
    ok(await owner.post(`/api/admin/owner/payments/${payment.id}/refund`, { reason: 'mistaken_payment', consequence: 'end_plan' }));
    assert.equal(await scalar<string>(sql`select app.profile_tier(${m.profileId}) as v`), 'standard');
    assert.equal((await billing(m)).boost.blocked, null);

    ok(await m.client.post(`/api/v1/profiles/${m.profileId}/pause`));
    rejected(await boost(m), 409, 'BOOST_NOT_PUBLISHED');
  });

  test('the owner sets prices, features a profile for 7 days and can end it; the backup reviewer cannot', async () => {
    const m = await publishedMember('featured@example.test', 'Featy');
    rejected(await reviewer.post(`/api/admin/owner/profiles/${m.profileId}/feature`, {}), 403, 'FORBIDDEN');
    const { id } = ok(await owner.post(`/api/admin/owner/profiles/${m.profileId}/feature`, {}), 201);
    rejected(await owner.post(`/api/admin/owner/profiles/${m.profileId}/feature`, {}), 409, 'ALREADY_FEATURED');
    const { promotions } = ok(await owner.get('/api/admin/owner/promotions'));
    const featured = promotions.find((p: { id: string }) => p.id === id);
    assert.equal(featured.kind, 'featured');
    assert.equal(Math.round((new Date(featured.endsAt).getTime() - new Date(featured.startsAt).getTime()) / DAY), 7);
    assert.equal(await scalar<string>(sql`select app.profile_tier(${m.profileId}) as v`), 'featured');
    ok(await owner.post(`/api/admin/owner/promotions/${id}/end`), 204);
    assert.equal(await scalar<string>(sql`select app.profile_tier(${m.profileId}) as v`), 'standard');

    // A change closes the price and adds a new one; a payment points at the price it was quoted (pricing v1.1).
    const usd = () =>
      t.db
        .select()
        .from(productPriceVersion)
        .where(and(eq(productPriceVersion.product, 'boost'), eq(productPriceVersion.currency, 'USD')))
        .orderBy(productPriceVersion.effectiveFrom);
    const buyer = await publishedMember('quoted-boost@example.test', 'Quoted');
    await livesIn(buyer, 'GB');
    const quoted = ok(await boost(buyer, { channel: 'wise' }), 201);
    const earlier = await usd();
    ok(await owner.put('/api/admin/owner/product-prices/boost/USD', { amountMinor: 500, durationHours: 168 }), 204);
    assert.equal((await usd()).length, earlier.length, 'the same price adds no version');
    ok(await owner.put('/api/admin/owner/product-prices/boost/USD', { amountMinor: 600, durationHours: 48 }), 204);
    const versions = await usd();
    assert.equal(versions.length, earlier.length + 1);
    assert.deepEqual(versions.slice(-2).map((v) => [v.amountMinor, v.durationHours, v.effectiveTo === null]), [[500, 168, false], [600, 48, true]]);
    const [stored] = await t.db.select().from(paymentSubmission).where(eq(paymentSubmission.id, quoted.id));
    assert.deepEqual([stored!.amountMinor, stored!.durationHours, stored!.productPriceVersionId], [500, 168, versions.at(-2)!.id]);
    const refused = (query: ReturnType<typeof sql>, reason: RegExp) =>
      assert.rejects(t.db.execute(query), (error: { cause?: Error; message: string }) => reason.test(`${error.message} ${error.cause?.message}`));
    await refused(sql`update product_price_version set amount_minor = 1 where id = ${versions.at(-1)!.id}`, /can only be closed/);
    await refused(sql`update product_price_version set effective_to = null where id = ${versions.at(-2)!.id}`, /can only be closed/);
    await refused(sql`delete from product_price_version where id = ${versions.at(-2)!.id}`, /never deleted/);
    rejected(await owner.put('/api/admin/owner/product-prices/boost/USD', { amountMinor: 500 }), 400, 'VALIDATION');
    rejected(await reviewer.get('/api/admin/owner/product-prices'), 403, 'FORBIDDEN');
    rejected(await owner.put('/api/admin/owner/product-prices/ownership/LKR', { amountMinor: 150000 }), 400, 'VALIDATION');
    const { prices } = ok(await owner.get('/api/admin/owner/product-prices'));
    assert.deepEqual(
      prices.map((p: { product: string; currency: string; amountMinor: number; durationHours: number | null }) => [p.product, p.currency, p.amountMinor, p.durationHours]),
      [['boost', 'LKR', 69900, 168], ['boost', 'USD', 600, 48]],
    );
  });
});

describe('Discover tiers, filters and cards (owner, 2 Dec 2026)', () => {
  test('featured in the carousel, a boosted profile first, and the new filters and card fields', async () => {
    const viewer = await publishedMember('viewer6@example.test', 'Viewer', { gender: 'man', heightCm: 175 });
    const plainOne = await publishedMember('plain6a@example.test', 'Plainone', { timeline: 'ready', relocation: 'prefer_to_stay', languages: ['Tamil'] });
    const boosted = await publishedMember('boost6@example.test', 'Boostie', { values: ['family', 'honesty'] });
    const featured = await publishedMember('feat6@example.test', 'Feata');
    const payment = ok(
      await boosted.client.post(`/api/v1/profiles/${boosted.profileId}/boosts`, { channel: 'lkr_bank_transfer', confirmRefundTerms: true, refundTermsVersion: REFUND_TERMS_VERSION }),
      201,
    );
    ok(await uploadReceipt(boosted, payment.id), 201);
    ok(await approve(payment.id, 'BOC TIER-1'));
    ok(await owner.post(`/api/admin/owner/profiles/${featured.profileId}/feature`, {}), 201);
    await t.db.execute(sql`update profile set "values" = '{family,kindness}' where id = ${viewer.profileId}`);

    const carousel = ok(await viewer.client.get(`/api/v1/discover/featured`)).profiles;
    assert.ok(carousel.some((card: { id: string; tier: string }) => card.id === featured.profileId && card.tier === 'featured'));

    // The Boost first, then the rest, page after page without repeats (the places: boosts.test.ts).
    const seen: { id: string; tier: string; activity: string | null }[] = [];
    let cursor: string | null = null;
    do {
      const query: string = `?gender=woman${cursor ? `&cursor=${cursor}` : ''}`;
      const page = ok(await viewer.client.get(`/api/v1/discover${query}`));
      seen.push(...page.profiles);
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(new Set(seen.map((card) => card.id)).size, seen.length, 'no profile twice');
    const firstStandard = seen.findIndex((card) => card.tier !== 'boosted');
    assert.ok(firstStandard > 0, 'at least one boosted card, first');
    assert.ok(seen.slice(firstStandard).every((card) => card.tier !== 'boosted'), 'every boosted card before every other');
    const boostCard = seen.find((card) => card.id === boosted.profileId)!;
    assert.equal(boostCard.tier, 'boosted');
    assert.equal(/score|sharedValues|percent/i.test(JSON.stringify(seen)), false, 'no score in Discover (pricing v1.1)');
    assert.equal(boostCard.activity, 'online', 'its member just used the app');

    const ids = async (query: string) => ok(await viewer.client.get(`/api/v1/discover${query}`)).profiles.map((card: { id: string }) => card.id);
    assert.deepEqual(await ids('?timeline=ready&relocation=prefer_to_stay&languages=Tamil,Hindi'), [plainOne.profileId]);
    // Selfie verified: the candidate's approved document came with a selfie (test documents always have one now).
    assert.ok((await ids('?selfieVerified=1&gender=woman')).includes(plainOne.profileId));
    // A case from before selfies were required (the trigger never lets a case lose its selfie, so it is switched off here).
    await t.db.execute(sql`alter table verification_case disable trigger verification_case_selfie`);
    await t.db.execute(sql`update verification_case set with_selfie = false where subject_user_id = (select candidate_user_id from profile where id = ${plainOne.profileId})`);
    await t.db.execute(sql`alter table verification_case enable trigger verification_case_selfie`);
    assert.ok(!(await ids('?selfieVerified=1&gender=woman')).includes(plainOne.profileId));
    rejected(await viewer.client.get('/api/v1/discover?languages=Klingon'), 400, 'VALIDATION');
  });
});

describe('contact details and social links after a match (owner, 2 and 25 Dec 2026)', () => {
  test('contact details on acceptance, asked for again after a withdrawal; one switch for social links; the manager decides until the candidate joins', async () => {
    const seeker = await publishedMember('seeker8@example.test', 'Seeker', { gender: 'man', heightCm: 177 });
    ok(await approve((await paid(seeker, 'starter_1m')).id, 'BOC SHARE-1'));
    const mother = await verifiedClient('mother8@example.test', 'Mother');
    const created = ok(await mother.post('/api/v1/profiles', { management: 'manager', relationship: 'mother', authorityDeclared: true }), 201);
    ok(await mother.patch(`/api/v1/profiles/${created.id}`, { version: created.version, ...base, displayName: 'Mira', gender: 'woman', birthDate: '1996-02-02', heightCm: 158 }));
    ok(await mother.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'phone', value: nextPhone() }), 201);
    ok(await mother.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'social', platform: 'instagram', value: 'mira.example' }), 201);
    ok(await mother.post(`/api/v1/profiles/${created.id}/publish`));
    const mira: Member = { client: mother, profileId: created.id };
    ok(await approve((await paid(mira, 'starter_1m')).id, 'BOC SHARE-2'));
    const asked = ok(await sendRequest(seeker, mira), 201);
    const { connectionId } = ok(await mother.post(`/api/v1/interests/${asked.id}/accept`));
    const share = (client: Client, action: string, category = 'contact') => client.post(`/api/v1/connections/${connectionId}/shares`, { category, action });
    const social = (client: Client, showSocialLinks: boolean) => client.patch(`/api/v1/profiles/${created.id}/social-links`, { showSocialLinks });
    const seen = async () => ok(await seeker.client.get(`/api/v1/discover/${created.id}?as=${seeker.profileId}`)).contacts as { kind: string }[];

    const kinds = async () => (await seen()).map((c) => c.kind).sort();
    assert.deepEqual(await kinds(), ['phone'], 'contact details on acceptance (D-R1); the social handle stays private');
    for (const action of ['request', 'grant', 'decline', 'withdraw']) rejected(await share(seeker.client, action, 'social'), 400, 'VALIDATION');
    rejected(await social(seeker.client, true), 404, 'NOT_FOUND');
    assert.equal(ok(await social(mother, true)).showSocialLinks, true);
    assert.deepEqual(await kinds(), ['phone', 'social'], 'shown at once, without asking');
    // Contact details keep their own permission: withdrawn, asked for, declined, and shared again unasked.
    assert.equal(ok(await share(mother, 'withdraw')).mine, 'withdrawn');
    assert.deepEqual(await kinds(), ['social']);
    rejected(await share(seeker.client, 'request'), 409, 'SHARE_ASKED_RECENTLY');
    assert.equal(ok(await share(mother, 'grant')).mine, 'granted');
    assert.deepEqual(await kinds(), ['phone', 'social']);

    // Once the candidate joins, only the candidate decides.
    ok(await mother.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'email', value: 'mira8@example.test' }), 201);
    ok(await mother.post(`/api/v1/profiles/${created.id}/invitations`, { channel: 'email', contact: 'mira8@example.test' }), 201);
    const token = latestInvitationToken(t.outbox, 'mira8@example.test');
    ok(await t.client().post('/api/v1/invitations/code', { token }));
    const code = latestCode(t.outbox, 'mira8@example.test');
    const candidate = await t.client().signIn('mira8@example.test', 'Mira');
    ok(await candidate.post('/api/v1/invitations/accept', { token, code }));
    rejected(await share(mother, 'withdraw'), 403, 'SHARE_NOT_ALLOWED');
    rejected(await social(mother, false), 403, 'SHARE_NOT_ALLOWED');
    ok(await share(candidate, 'withdraw'));
    assert.deepEqual(await kinds(), ['social'], 'withdrawn at once');
    const revoked = await scalar<number>(
      sql`select count(*)::int as v from disclosure_event where connection_id = ${connectionId} and subject_profile_id = ${created.id} and action = 'revoked'`,
    );
    assert.ok(revoked >= 1, 'the withdrawal is logged');
    assert.equal(ok(await social(candidate, false)).showSocialLinks, false);
    assert.deepEqual(await kinds(), [], 'hidden at once');
  });
});
