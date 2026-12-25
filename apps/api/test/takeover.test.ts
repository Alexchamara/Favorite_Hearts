/**
 * Taking a profile over is free (pricing v1.1, phase pr-6; drizzle/0053_free_takeover_rules.sql), through the real HTTP API:
 * removing the manager or asking after withdrawn consent opens a request, and the profile passes to its candidate by itself
 * once their phone, selfie and identity document are approved, in whatever order, with its plan, renewal and Boosts. Fees
 * sent before this are refunded or rejected, never approved.
 */
import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { and, eq, sql } from 'drizzle-orm';
import { entitlementEvent, ownershipRequest, paymentProof, paymentSubmission } from '../src/db/schema/billing.ts';
import { memberAccount, profile } from '../src/db/schema/members.ts';
import { notificationOutbox } from '../src/db/schema/operations.ts';
import { verificationCase } from '../src/db/schema/trust.ts';
import { notificationEmail } from '../src/messaging/templates.ts';
import { createTestApp, latestCode, latestInvitationToken, staffBrowser, type AdminClient, type Client, type Res } from './harness.ts';

let t: Awaited<ReturnType<typeof createTestApp>>;
let owner: AdminClient;
let reviewer: AdminClient;

const ok = (res: Res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body;
};
const rejected = (res: Res, status: number, code: string) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.code, code, JSON.stringify(res.body));
};
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000);
let seq = 0;
const phone = () => `+9477444${String(++seq).padStart(4, '0')}`;

type Managed = { manager: Client; candidate: Client; profileId: string; candidateId: string };

async function decide(client: Client, decision: 'approved' | 'rejected' = 'approved') {
  const { cases } = ok(await client.get('/api/v1/verification'));
  ok(await reviewer.post(`/api/admin/staff/verification/${cases[0].id}/decision`, { decision, ...(decision === 'rejected' ? { reason: 'The photo is not clear enough.' } : {}) }));
}
const check = async (client: Client) => {
  ok(await client.verifyPhone(phone()));
  ok(await client.sendDocument(), 201);
  await decide(client);
};

/** A manager's profile (published, or a draft whose setup is finished) whose candidate has joined, not yet checked. */
async function managed(name: string, { draft = false } = {}): Promise<Managed> {
  const manager = await t.client().signIn(`${name}-manager@takeover.test`, `${name} Manager`);
  if (!draft) await check(manager);
  const created = ok(await manager.post('/api/v1/profiles', { management: 'manager', relationship: 'mother', authorityDeclared: true }), 201);
  ok(
    await manager.patch(`/api/v1/profiles/${created.id}`, {
      version: created.version, displayName: name, gender: 'woman', birthDate: '1996-06-06', heightCm: 160, countryCode: 'LK', city: 'Galle',
      occupation: 'Teacher', education: 'BSc', maritalStatus: 'never_married', bio: 'Kind, steady and close to family; looking for an honest shared future.',
    }),
  );
  const email = `${name}@takeover.test`;
  ok(await manager.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'phone', value: phone() }), 201);
  ok(await manager.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'email', value: email }), 201);
  if (draft) await t.db.update(profile).set({ setupCompletedAt: new Date() }).where(eq(profile.id, created.id));
  else ok(await manager.post(`/api/v1/profiles/${created.id}/publish`));
  ok(await manager.post(`/api/v1/profiles/${created.id}/invitations`, { channel: 'email', contact: email }), 201);
  const token = latestInvitationToken(t.outbox, email);
  ok(await t.client().post('/api/v1/invitations/code', { token }));
  const code = latestCode(t.outbox, email);
  const candidate = await t.client().signIn(email, name);
  ok(await candidate.post('/api/v1/invitations/accept', { token, code }));
  const [row] = await t.db.select().from(profile).where(eq(profile.id, created.id));
  return { manager, candidate, profileId: created.id, candidateId: row!.candidateUserId! };
}
const takeOver = async (m: Managed) => ok(await m.candidate.post(`/api/v1/profiles/${m.profileId}/take-over`));
const view = async (m: Managed) => ok(await m.candidate.get(`/api/v1/profiles/${m.profileId}`));
const billing = async (m: Managed) => ok(await m.candidate.get(`/api/v1/profiles/${m.profileId}/billing`));
const requests = (m: Managed) => t.db.select().from(ownershipRequest).where(eq(ownershipRequest.profileId, m.profileId));
const mails = (m: Managed, template: string, userId = m.candidateId) =>
  t.db.select().from(notificationOutbox).where(and(eq(notificationOutbox.recipientUserId, userId), eq(notificationOutbox.template, template)));
const isTheirs = async (m: Managed) => {
  const now = await view(m);
  return [now.management, now.me.canEdit, now.manager];
};
const WAITING = ['manager', false, null];
const THEIRS = ['self', true, null];

before(async () => {
  t = await createTestApp();
  owner = await staffBrowser(t, 'owner@favoritehearts.test', 'owner');
  reviewer = await staffBrowser(t, 'reviewer@favoritehearts.test', 'backup_reviewer');
});

describe('the profile passes to its candidate when their checks are approved', () => {
  test('from Sri Lanka: not before, then by itself, hidden until published, with the plan, the renewal and the Boosts', async () => {
    const m = await managed('sanduni');
    const event = { profileId: m.profileId, planId: 'premium_6m', includedBoosts: 2, dailyRequestCap: 30 };
    await t.db.insert(entitlementEvent).values({ ...event, kind: 'grant', startsAt: inDays(-10), endsAt: inDays(20) });
    await t.db.insert(entitlementEvent).values({ ...event, kind: 'renewal', startsAt: inDays(20), endsAt: inDays(200) });
    const planOf = async () => {
      const usage = ok(await m.candidate.get(`/api/v1/profiles/${m.profileId}/plan`));
      const { included } = (await billing(m)).boost;
      return { active: usage.active, plan: usage.planName, endsAt: usage.endsAt, renewal: usage.renewal, boosts: { total: included.total, left: included.left, useBy: included.useBy } };
    };
    const planBefore = await planOf();
    assert.deepEqual([planBefore.active, planBefore.boosts.left, Boolean(planBefore.renewal)], [true, 2, true]);

    const removed = await takeOver(m);
    assert.deepEqual([removed.management, removed.status, removed.me.canEdit, removed.manager], ['manager', 'paused', false, null]);
    rejected(await m.manager.get(`/api/v1/profiles/${m.profileId}`), 404, 'NOT_FOUND');
    assert.equal((await billing(m)).ownership.reason, 'manager_removed');
    rejected(await m.candidate.post(`/api/v1/profiles/${m.profileId}/publish`), 403, 'CANNOT_EDIT');

    ok(await m.candidate.verifyPhone(phone()));
    assert.deepEqual(await isTheirs(m), WAITING, 'the phone alone is not enough');
    ok(await m.candidate.sendDocument(), 201);
    assert.deepEqual(await isTheirs(m), WAITING, 'a document under review is not enough');
    await decide(m.candidate, 'rejected');
    assert.deepEqual(await isTheirs(m), WAITING, 'a rejected document is not enough');
    ok(await m.candidate.sendDocument(), 201);
    await decide(m.candidate);

    assert.deepEqual(await isTheirs(m), THEIRS);
    assert.equal((await view(m)).status, 'paused', 'hidden until they publish it');
    assert.deepEqual((await requests(m)).map((r) => [r.status, r.paymentSubmissionId]), [['approved', null]]);
    assert.equal((await billing(m)).ownership, null);
    assert.deepEqual(await planOf(), planBefore);
    assert.equal((await t.db.select().from(paymentSubmission).where(eq(paymentSubmission.profileId, m.profileId))).length, 0, 'nothing was paid');
    const [mail] = await mails(m, 'ownership_approved');
    const email = notificationEmail('en', mail!.template, mail!.payload as Record<string, unknown>, 'https://example.test');
    assert.match(email!.text, /You now run sanduni yourself, for free/);
    assert.equal(ok(await m.candidate.post(`/api/v1/profiles/${m.profileId}/publish`)).status, 'published');
    assert.equal(ok(await m.candidate.post(`/api/v1/profiles/${m.profileId}/boosts/included`, { left: 2 }), 201).source, 'included');
  });

  test('from abroad, with the document approved first and the phone last: free as well', async () => {
    const m = await managed('oshadi');
    await t.db.update(memberAccount).set({ residenceCountry: 'GB' }).where(eq(memberAccount.userId, m.candidateId));
    ok(await m.candidate.sendDocument('passport'), 201);
    await decide(m.candidate);
    await takeOver(m);
    assert.deepEqual(await isTheirs(m), WAITING);
    ok(await m.candidate.verifyPhone('+447700900321'));
    assert.deepEqual(await isTheirs(m), THEIRS);
    assert.equal((await t.db.select().from(paymentSubmission).where(eq(paymentSubmission.profileId, m.profileId))).length, 0);
  });

  test('at once for a candidate whose checks are already approved', async () => {
    const m = await managed('tharushi');
    await check(m.candidate);
    assert.deepEqual(await isTheirs(m).then((v) => v.slice(0, 2)), ['manager', false], 'nothing passes until they ask');
    const taken = await takeOver(m);
    assert.deepEqual([taken.management, taken.status, taken.me.canEdit], ['self', 'paused', true]);
    assert.equal((await mails(m, 'ownership_approved')).length, 1);
    rejected(await m.candidate.post(`/api/v1/profiles/${m.profileId}/take-over`), 409, 'ALREADY_SELF_MANAGED');
  });

  test('a document approved without a selfie does not count; sent again with one, it does', async () => {
    const m = await managed('nethmi');
    ok(await m.candidate.verifyPhone(phone()));
    await t.db.insert(verificationCase).values({ subjectUserId: m.candidateId, documentType: 'nic', status: 'approved', reviewedAt: new Date() });
    await takeOver(m);
    assert.deepEqual(await isTheirs(m), WAITING);
    assert.deepEqual(ok(await m.candidate.get('/api/v1/verification')).cases.map((c: { status: string; withSelfie: boolean }) => [c.status, c.withSelfie]), [['approved', false]]);
    ok(await m.candidate.sendDocument(), 201);
    await decide(m.candidate);
    assert.deepEqual(await isTheirs(m), THEIRS);
  });

  test('a draft whose setup the manager finished is not published by itself', async () => {
    const m = await managed('hiruni', { draft: true });
    const removed = await takeOver(m);
    assert.deepEqual([removed.status, removed.publishPending], ['draft', false]);
    await check(m.candidate);
    const mine = await view(m);
    assert.deepEqual([mine.management, mine.status, mine.publishPending, mine.setupCompletedAt], ['self', 'draft', false, null]);
  });
});

describe('after withdrawing consent', () => {
  test('the candidate asks, the checks complete it, the objection is lifted and the manager is told', async () => {
    const m = await managed('dilini');
    ok(await m.candidate.post(`/api/v1/profiles/${m.profileId}/withdraw-consent`));
    ok(await m.candidate.post(`/api/v1/profiles/${m.profileId}/ownership-request`), 201);
    assert.equal((await billing(m)).ownership.reason, 'consent_withdrawn');
    await check(m.candidate);
    assert.deepEqual(await isTheirs(m), THEIRS);
    assert.equal((await view(m)).candidate.objectedAt, null);
    rejected(await m.manager.get(`/api/v1/profiles/${m.profileId}`), 404, 'NOT_FOUND');
    const managerId = ok(await m.manager.get('/api/auth/get-session')).user.id;
    assert.equal((await mails(m, 'manager_removed', managerId)).length, 1);
    ok(await m.candidate.post(`/api/v1/profiles/${m.profileId}/publish`));
  });

  test('without a request the checks change nothing; asking afterwards completes it at once', async () => {
    const m = await managed('sewwandi');
    ok(await m.candidate.post(`/api/v1/profiles/${m.profileId}/withdraw-consent`));
    await check(m.candidate);
    assert.equal((await view(m)).management, 'manager');
    assert.equal(ok(await m.candidate.post(`/api/v1/profiles/${m.profileId}/ownership-request`), 201).management, 'self');
  });

  test('a manager who hands the profile over after that leaves nothing in the candidate’s way', async () => {
    const m = await managed('piumi');
    ok(await m.candidate.post(`/api/v1/profiles/${m.profileId}/withdraw-consent`));
    ok(await m.candidate.post(`/api/v1/profiles/${m.profileId}/ownership-request`), 201);
    ok(await m.manager.post(`/api/v1/profiles/${m.profileId}/hand-over`), 204);
    assert.deepEqual((await requests(m)).map((r) => r.status), ['approved']);
    assert.equal((await view(m)).candidate.objectedAt, null);
    await check(m.candidate);
    assert.equal(ok(await m.candidate.post(`/api/v1/profiles/${m.profileId}/publish`)).status, 'published');
  });
});

describe('fees sent before taking over became free', () => {
  async function oldFee(name: string) {
    const m = await managed(name);
    await takeOver(m);
    const [fee] = await t.db
      .insert(paymentSubmission)
      .values({
        profileId: m.profileId, payerUserId: m.candidateId, product: 'ownership', currency: 'LKR', amountMinor: 150000, reference: `FHOLD-${name}`,
        channel: 'lkr_bank_transfer', declaredResidenceCountry: 'LK', status: 'pending_review', proofKey: 'k', proofSubmittedAt: new Date(),
      })
      .returning();
    await t.db.insert(paymentProof).values({ paymentId: fee!.id, objectKey: 'k', uploadedByUserId: m.candidateId });
    await t.db.update(ownershipRequest).set({ paymentSubmissionId: fee!.id }).where(eq(ownershipRequest.profileId, m.profileId));
    ok(await owner.post(`/api/admin/owner/members/${m.candidateId}/residence`, { country: 'LK' }));
    return { m, id: fee!.id };
  }
  const emailOf = async (m: Managed, template: string) => {
    const [mail] = await mails(m, template);
    return notificationEmail('en', template, mail!.payload as Record<string, unknown>, 'https://example.test')!.text;
  };

  test('it waits in the owner’s queue, cannot be approved, and is refunded; the profile passes all the same', async () => {
    const { m, id } = await oldFee('feerefund');
    const { payments } = ok(await owner.get('/api/admin/owner/payments?status=waiting'));
    assert.ok(payments.some((p: { id: string }) => p.id === id));
    rejected(await owner.post(`/api/admin/owner/payments/${id}/approve`, { settlementRef: 'BOC FEE-1' }), 409, 'FEE_REMOVED');
    assert.deepEqual((await billing(m)).history.map((p: { product: string; status: string }) => [p.product, p.status]), [['ownership', 'pending_review']]);
    ok(await owner.post(`/api/admin/owner/payments/${id}/refund`, { reason: 'fee_removed', consequence: 'keep_plan', settlementRef: 'BOC FEE-1' }));
    const text = await emailOf(m, 'payment_refunded');
    assert.match(text, /Payment FHOLD-feerefund for taking over a profile was refunded/);
    assert.match(text, /Taking over a profile is free now, so we returned the fee/);
    assert.doesNotMatch(text, /plan/i);
    await check(m.candidate);
    assert.deepEqual(await isTheirs(m), THEIRS);
  });

  test('one that never arrived is rejected, and is not sent again', async () => {
    const { m, id } = await oldFee('feereject');
    ok(await owner.post(`/api/admin/owner/payments/${id}/reject`, { reason: 'The transfer is not in our statement.' }));
    assert.equal((await billing(m)).history[0].canResubmit, false);
    const text = await emailOf(m, 'payment_rejected');
    assert.match(text, /for taking over a profile/);
    assert.match(text, /you do not need to pay again/);
  });

  test('the reason is only for that fee, and nobody can start one', async () => {
    const m = await managed('noplanfee');
    const [plan] = await t.db
      .insert(paymentSubmission)
      .values({ profileId: m.profileId, payerUserId: m.candidateId, product: 'boost', currency: 'LKR', amountMinor: 69900, reference: 'FHBOOSTX', channel: 'lkr_bank_transfer', durationHours: 168, status: 'pending_review', proofKey: 'k' })
      .returning();
    rejected(await owner.post(`/api/admin/owner/payments/${plan!.id}/refund`, { reason: 'fee_removed', consequence: 'keep_plan', settlementRef: 'BOC X-1' }), 400, 'REASON_REQUIRED');
    await assert.rejects(
      t.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.user_id', ${m.candidateId}, true)`);
        await tx.execute(sql`select app.start_product_payment(${m.profileId}, 'ownership', 'lkr_bank_transfer', 'refund-v2')`);
      }),
      (error: { cause?: Error }) => /product_unavailable/.test(String(error.cause?.message)),
    );
  });
});
