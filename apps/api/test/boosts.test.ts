/**
 * Boosts (pricing v1.1, phase pr-5; drizzle/0051_boost_rules.sql) through the real HTTP API: one runs and one waits, a
 * payment keeps its place, the Boosts a plan includes, the clock while a profile is hidden, what ends a Boost, the
 * owner's switch, and the places in Discover (at most three a page, nobody twice, everyone in turn).
 */
import assert from 'node:assert/strict';
import { REFUND_TERMS_VERSION } from '@fh/shared';
import { before, describe, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { entitlementEvent, paymentChannelSetting, profilePromotion } from '../src/db/schema/billing.ts';
import { profile } from '../src/db/schema/members.ts';
import { notificationOutbox } from '../src/db/schema/operations.ts';
import { notificationEmail } from '../src/messaging/templates.ts';
import { createTestApp, staffBrowser, type AdminClient, type Client, type Res } from './harness.ts';

let t: Awaited<ReturnType<typeof createTestApp>>;
let owner: AdminClient;
let reviewer: AdminClient;
let image: Buffer;

type Member = { client: Client; profileId: string; userId: string };
type Card = { id: string; tier: string };
type Page = { profiles: Card[]; nextCursor: string | null };

const ok = (res: Res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body;
};
const rejected = (res: Res, status: number, code: string) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.code, code, JSON.stringify(res.body));
};
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const inDays = (n: number) => new Date(Date.now() + n * DAY);
/** Within a minute: the tests move rows in time and the clock runs on. */
const near = (actual: string | Date, expected: Date | number, message?: string) => {
  const gap = new Date(actual).getTime() - new Date(expected).getTime();
  assert.ok(Math.abs(gap) < 60_000, `${message ?? 'time'}: off by ${gap / HOUR} hours`);
};

let seq = 0;
const phone = () => `+9477666${String(++seq).padStart(4, '0')}`;

async function publishedMember(name: string, gender: 'man' | 'woman' = 'woman'): Promise<Member> {
  const client = await t.client().signIn(`${name.toLowerCase()}@boosts.test`, name);
  ok(await client.verifyPhone(phone()));
  const submitted = ok(await client.sendDocument(), 201);
  ok(await reviewer.post(`/api/admin/staff/verification/${submitted.id}/decision`, { decision: 'approved' }));
  const created = ok(await client.post('/api/v1/profiles', { management: 'self', adultDeclared: true }), 201);
  ok(
    await client.patch(`/api/v1/profiles/${created.id}`, {
      version: created.version, displayName: name, gender, birthDate: '1995-03-03', heightCm: 165, countryCode: 'LK', city: 'Colombo',
      occupation: 'Engineer', education: 'BSc', maritalStatus: 'never_married', bio: 'Kind, steady and close to family; looking for an honest shared future.',
    }),
  );
  ok(await client.post(`/api/v1/profiles/${created.id}/contacts`, { person: 'candidate', kind: 'phone', value: phone() }), 201);
  ok(await client.post(`/api/v1/profiles/${created.id}/publish`));
  const [row] = await t.db.select().from(profile).where(eq(profile.id, created.id));
  return { client, profileId: created.id, userId: row!.createdByUserId! };
}

/** A plan written into the database, so its end can be placed. */
async function plan(m: Member, includedBoosts: number, endsAt = inDays(60), planId = 'premium_6m') {
  const [event] = await t.db.insert(entitlementEvent).values({ profileId: m.profileId, kind: 'grant', planId, startsAt: inDays(-10), endsAt, includedBoosts }).returning();
  return event!;
}
const overview = async (m: Member) => ok(await m.client.get(`/api/v1/profiles/${m.profileId}/billing`)).boost;
const usage = async (m: Member) => ok(await m.client.get(`/api/v1/profiles/${m.profileId}/plan`));
const order = (m: Member) => m.client.post(`/api/v1/profiles/${m.profileId}/boosts`, { channel: 'lkr_bank_transfer', confirmRefundTerms: true, refundTermsVersion: REFUND_TERMS_VERSION });
const startIncluded = (m: Member, left: number) => m.client.post(`/api/v1/profiles/${m.profileId}/boosts/included`, { left });
const receipt = (m: Member, paymentId: string) => {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(image)], 'receipt.jpg', { type: 'image/jpeg' }));
  return m.client.post(`/api/v1/payments/${paymentId}/proof`, form);
};
async function approve(paymentId: string, settlementRef: string) {
  const { payer, residence } = ok(await owner.get(`/api/admin/owner/payments/${paymentId}`));
  if (residence.status === 'declared') ok(await owner.post(`/api/admin/owner/members/${payer.userId}/residence`, { country: residence.country }));
  return ok(await owner.post(`/api/admin/owner/payments/${paymentId}/approve`, { settlementRef }));
}
async function buy(m: Member, settlementRef: string) {
  const payment = ok(await order(m), 201);
  ok(await receipt(m, payment.id), 201);
  return { id: payment.id as string, ...(await approve(payment.id, settlementRef)) };
}
const boostsOf = (m: Member) => t.db.select().from(profilePromotion).where(eq(profilePromotion.profileId, m.profileId)).orderBy(profilePromotion.createdAt);
/** As if this member's Boosts had been set `hours` earlier. */
const earlier = (m: Member, hours: number) =>
  t.db.execute(sql`update profile_promotion set starts_at = starts_at - make_interval(hours => ${hours}), ends_at = ends_at - make_interval(hours => ${hours}) where profile_id = ${m.profileId}`);
const report = async (by: Member, about: Member) => {
  ok(await by.client.post('/api/v1/reports', { reporterProfileId: by.profileId, profileId: about.profileId, category: 'scam', detail: 'Test' }), 201);
  const { reports } = ok(await reviewer.get('/api/admin/staff/reports?status=open'));
  return reports.find((r: { target: { profileId: string } }) => r.target.profileId === about.profileId) as { id: string; target: { boosted: boolean } };
};

let viewer: Member;

before(async () => {
  t = await createTestApp();
  image = await sharp({ create: { width: 900, height: 700, channels: 3, background: '#d8c7b0' } }).jpeg().toBuffer();
  owner = await staffBrowser(t, 'owner@favoritehearts.test', 'owner');
  reviewer = await staffBrowser(t, 'reviewer@favoritehearts.test', 'backup_reviewer');
  await t.db.update(paymentChannelSetting).set({ enabled: true, instructions: 'TEST ONLY bank details, not real' }).where(eq(paymentChannelSetting.channel, 'lkr_bank_transfer'));
  viewer = await publishedMember('Viewer', 'man');
});

describe('one runs and one waits', () => {
  test('a second Boost waits for the first; a third is refused; a payment keeps its place', async () => {
    const m = await publishedMember('Queue');
    const first = await buy(m, 'Q-1');
    near(first.startsAt, Date.now());
    near(first.endsAt, inDays(7));

    // The second is ordered while the first runs, and an open payment already takes the waiting place.
    const second = ok(await order(m), 201);
    await plan(m, 2);
    assert.equal((await overview(m)).included.blocked, 'queue_full');
    rejected(await startIncluded(m, 2), 409, 'BOOST_QUEUE_FULL');
    ok(await receipt(m, second.id), 201);
    const detail = ok(await owner.get(`/api/admin/owner/payments/${second.id}`));
    near(detail.boostNow.startsAt, new Date(first.endsAt), 'the owner sees when it would start');
    assert.equal(detail.boostNow.hidden, null);
    const waiting = await approve(second.id, 'Q-2');
    assert.equal(waiting.startsAt, first.endsAt);
    assert.equal(new Date(waiting.endsAt).getTime() - new Date(waiting.startsAt).getTime(), 168 * HOUR);

    const now = await overview(m);
    assert.deepEqual([now.blocked, now.promotions.map((p: { source: string }) => p.source)], ['queue_full', ['paid', 'paid']]);
    rejected(await order(m), 409, 'BOOST_QUEUE_FULL');
    near((await usage(m)).boostEndsAt, new Date(waiting.endsAt), 'the warnings name the end of both');

    const [mail] = await t.db.select().from(notificationOutbox).where(eq(notificationOutbox.eventKey, `payment.approved:${second.id}`));
    const email = notificationEmail('en', mail!.template, mail!.payload as Record<string, unknown>, 'http://app')!;
    assert.match(email.subject, /confirmed/);
    assert.match(email.text, /already has a Boost, so this one starts when that one ends/);

    // The first is refunded: it stops, and the one behind it starts now with its full length.
    ok(await owner.post(`/api/admin/owner/payments/${first.id}/refund`, { reason: 'mistaken_payment', consequence: 'end_plan' }));
    const [refunded, moved] = await boostsOf(m);
    assert.equal(refunded!.endReason, 'refund');
    near(moved!.startsAt, Date.now());
    near(moved!.endsAt, inDays(7));
    assert.equal(ok(await owner.get(`/api/admin/owner/payments/${first.id}`)).promotion.endReason, 'refund');
  });

  test('the owner ends a Boost: the one that waits starts', async () => {
    const m = await publishedMember('Ended');
    await plan(m, 2);
    const running = ok(await startIncluded(m, 2), 201);
    ok(await startIncluded(m, 1), 201);
    const { promotions } = ok(await owner.get('/api/admin/owner/promotions'));
    assert.deepEqual(promotions.filter((p: { profileId: string }) => p.profileId === m.profileId).map((p: { source: string }) => p.source), ['included', 'included']);
    ok(await owner.post(`/api/admin/owner/promotions/${running.id}/end`), 204);
    const [ended, next] = await boostsOf(m);
    assert.equal(ended!.endReason, 'owner');
    near(next!.startsAt, Date.now());
    near(next!.endsAt, inDays(7));
  });
});

describe('Boosts included in a plan', () => {
  test('the member starts them; a second click uses no second Boost; none is left after that', async () => {
    const m = await publishedMember('Included');
    assert.equal((await overview(m)).included, null, 'no plan');
    rejected(await startIncluded(m, 1), 409, 'BOOST_NONE_LEFT');
    const term = await plan(m, 2);
    const offer = (await overview(m)).included;
    assert.deepEqual([offer.total, offer.left, offer.blocked], [2, 2, null]);
    near(offer.useBy, term.endsAt!);
    assert.equal('termId' in offer, false);

    const [one, two] = await Promise.all([startIncluded(m, 2), startIncluded(m, 2)]);
    assert.deepEqual([one.status, two.status].sort(), [201, 409], 'two clicks, one Boost');
    rejected(one.status === 409 ? one : two, 409, 'BOOST_CHANGED');
    const started = (one.status === 201 ? one : two).body;
    assert.equal(started.source, 'included');
    assert.equal(new Date(started.endsAt).getTime() - new Date(started.startsAt).getTime(), 168 * HOUR);

    const waits = ok(await startIncluded(m, 1), 201);
    assert.equal(waits.startsAt, started.endsAt);
    const after = (await overview(m)).included;
    assert.deepEqual([after.left, after.blocked], [0, 'none_left']);
    rejected(await viewer.client.post(`/api/v1/profiles/${m.profileId}/boosts/included`, { left: 1 }), 404, 'NOT_FOUND');
  });

  test('one can wait only if it would start before the plan ends; one that runs finishes after the plan', async () => {
    const m = await publishedMember('Lastdays');
    await plan(m, 2, inDays(3));
    const started = ok(await startIncluded(m, 2), 201);
    near(started.endsAt, inDays(7), 'past the end of the plan');
    assert.equal((await overview(m)).included.blocked, 'after_plan');
    rejected(await startIncluded(m, 1), 409, 'BOOST_AFTER_PLAN');

    // The plan runs out: the Boost goes on, and the one that was not used is gone.
    const event = (await t.db.select().from(entitlementEvent).where(eq(entitlementEvent.profileId, m.profileId)))[0]!;
    await t.db.execute(sql`alter table entitlement_event disable trigger entitlement_event_append_only`);
    await t.db.update(entitlementEvent).set({ endsAt: inDays(-1) }).where(eq(entitlementEvent.id, event.id));
    await t.db.execute(sql`alter table entitlement_event enable trigger entitlement_event_append_only`);
    const later = await overview(m);
    assert.deepEqual([later.included, later.promotions.length], [null, 1]);
    rejected(await startIncluded(m, 1), 409, 'BOOST_NONE_LEFT');
  });

  test('a renewal brings its own Boosts when it starts, not before', async () => {
    const m = await publishedMember('Renewed');
    await plan(m, 1, inDays(5), 'premium_3m');
    await t.db.insert(entitlementEvent).values({ profileId: m.profileId, kind: 'renewal', planId: 'premium_6m', startsAt: inDays(5), endsAt: inDays(185), includedBoosts: 2 });
    const { included } = await overview(m);
    assert.deepEqual([included.total, included.left], [1, 1]);
    near(included.useBy, inDays(5), 'the old term’s Boost goes with the old term');
  });

  test('a plan that is cut short takes the Boost that waits, not the one that runs', async () => {
    const m = await publishedMember('Cutshort');
    await plan(m, 2);
    ok(await startIncluded(m, 2), 201);
    ok(await startIncluded(m, 1), 201);
    ok(await owner.post(`/api/admin/owner/profiles/${m.profileId}/plan/revoke`, { reason: 'Testing' }));
    const [runs, waited] = await boostsOf(m);
    assert.equal(runs!.endedAt, null);
    assert.equal(waited!.endReason, 'plan_ended');
  });
});

describe('who can have one', () => {
  test('a profile hidden by reports cannot; the owner’s switch stops new sales only', async () => {
    const m = await publishedMember('Switch');
    await plan(m, 1);
    const payment = ok(await order(m), 201);
    ok(await owner.put('/api/admin/settings/boost_enabled', { value: 0, reason: 'Testing the switch' }));
    rejected(await owner.put('/api/admin/settings/boost_enabled', { value: 2, reason: 'Testing' }), 400, 'VALIDATION');
    rejected(await reviewer.put('/api/admin/settings/boost_enabled', { value: 1, reason: 'Testing' }), 403, 'FORBIDDEN');

    // Another member cannot order; this one can still pay for the order made before, and start the plan's own.
    const other = await publishedMember('Toolate');
    assert.equal((await overview(other)).blocked, 'sales_off');
    rejected(await order(other), 409, 'BOOST_SALES_OFF');
    ok(await receipt(m, payment.id), 201);
    assert.equal((await approve(payment.id, 'S-1')).status, 'approved');
    ok(await startIncluded(m, 1), 201);
    assert.equal((await boostsOf(m)).filter((b) => b.endedAt === null).length, 2, 'what was bought goes on');
    ok(await owner.put('/api/admin/settings/boost_enabled', { value: 1, reason: 'Testing the switch' }));
    assert.equal((await overview(other)).blocked, null);

    await t.db.update(profile).set({ moderationHiddenAt: new Date() }).where(eq(profile.id, other.profileId));
    assert.equal((await overview(other)).blocked, 'hidden');
    rejected(await order(other), 409, 'BOOST_HIDDEN');
  });
});

describe('the clock, and what ends a Boost', () => {
  test('pausing does not stop the clock', async () => {
    const m = await publishedMember('Paused');
    const { endsAt } = await buy(m, 'P-1');
    ok(await m.client.post(`/api/v1/profiles/${m.profileId}/pause`));
    const cards = ok(await viewer.client.get('/api/v1/discover?gender=woman')).profiles as Card[];
    assert.ok(!cards.some((card) => card.id === m.profileId));
    await t.db.execute(sql`update profile set status = 'published' where id = ${m.profileId}`);
    near((await usage(m)).boostEndsAt, new Date(endsAt), 'nothing given back');
  });

  test('marking engaged ends every Boost', async () => {
    const m = await publishedMember('Engaged');
    await plan(m, 2);
    ok(await startIncluded(m, 2), 201);
    ok(await startIncluded(m, 1), 201);
    ok(await m.client.post(`/api/v1/profiles/${m.profileId}/engaged`, { confirmForfeit: true }));
    assert.deepEqual((await boostsOf(m)).map((b) => b.endReason), ['engaged_or_married', 'engaged_or_married']);
  });

  test('an upheld report ends it; a dismissed one gives the hidden time back, to the one that waits too', async () => {
    const m = await publishedMember('Reported');
    await plan(m, 2);
    ok(await startIncluded(m, 2), 201);
    ok(await startIncluded(m, 1), 201);
    const wrong = await report(viewer, m);
    assert.equal(wrong.target.boosted, true, 'staff see that a Boost is at stake');
    // Three days in, of which the last two hidden.
    await earlier(m, 72);
    await t.db.update(profile).set({ moderationHiddenAt: inDays(-2) }).where(eq(profile.id, m.profileId));
    ok(await reviewer.post(`/api/admin/staff/reports/${wrong.id}/decision`, { decision: 'dismissed' }));
    const [runs, waits] = await boostsOf(m);
    near(runs!.startsAt, inDays(-3));
    near(runs!.endsAt, inDays(6), 'one day used of seven');
    near(waits!.startsAt, inDays(6));
    near(waits!.endsAt, inDays(13));

    const right = await report(viewer, m);
    ok(await reviewer.post(`/api/admin/staff/reports/${right.id}/decision`, { decision: 'upheld', note: 'Test' }));
    assert.deepEqual((await boostsOf(m)).map((b) => b.endReason), ['violation', 'violation']);
  });

  test('a Boost that would have ended while the profile was wrongly hidden runs its remaining time', async () => {
    const m = await publishedMember('Ranout');
    await buy(m, 'R-1');
    await report(viewer, m);
    // Ten days ago it began, and it was hidden after two: seven days are over, five were lost.
    await earlier(m, 240);
    await t.db.update(profile).set({ moderationHiddenAt: inDays(-8) }).where(eq(profile.id, m.profileId));
    assert.equal((await usage(m)).boostEndsAt, null);
    ok(await reviewer.post(`/api/admin/moderation/profiles/${m.profileId}/restore`, { note: 'Wrongly hidden' }));
    near((await usage(m)).boostEndsAt, inDays(5));
  });

  test('a lifted suspension gives its time back once, also when the profile was hidden as well', async () => {
    const m = await publishedMember('Suspended');
    const term = await plan(m, 2);
    ok(await startIncluded(m, 2), 201);
    await report(viewer, m);
    ok(await owner.post(`/api/admin/moderation/profiles/${m.profileId}/suspend`, { reason: 'Testing' }));
    // Four days in: hidden for the last three, suspended for the last two of them.
    await earlier(m, 96);
    await t.db.update(profile).set({ moderationHiddenAt: inDays(-3), suspendedAt: inDays(-2) }).where(eq(profile.id, m.profileId));
    ok(await owner.post(`/api/admin/moderation/profiles/${m.profileId}/unsuspend`, { reason: 'Testing' }));
    near((await usage(m)).boostEndsAt, inDays(3), 'still hidden: nothing back yet');
    ok(await owner.post(`/api/admin/moderation/profiles/${m.profileId}/restore`, { note: 'Wrongly hidden' }));
    near((await usage(m)).boostEndsAt, inDays(6), 'three days, not five');

    // The plan moved by the suspension is the same term: the Boost already used still counts.
    const { included } = await overview(m);
    assert.deepEqual([included.total, included.left], [2, 1]);
    near(included.useBy, term.endsAt!.getTime() + 2 * DAY);

    // The other way round: shown again while suspended, then the suspension is lifted.
    ok(await owner.post(`/api/admin/moderation/profiles/${m.profileId}/suspend`, { reason: 'Testing' }));
    await earlier(m, 48);
    await t.db.update(profile).set({ suspendedAt: inDays(-2) }).where(eq(profile.id, m.profileId));
    ok(await owner.post(`/api/admin/moderation/profiles/${m.profileId}/unsuspend`, { reason: 'Testing' }));
    near((await usage(m)).boostEndsAt, inDays(6));
  });
});

describe('the Boosted places in Discover', () => {
  const boosted: string[] = [];
  const plain: string[] = [];
  let seeker: Member;

  /** Published profiles straight in the database, the first the oldest. All live in Matara, so a filter finds only them. */
  async function matara(count: number, into: string[]) {
    for (let i = 0; i < count; i += 1) {
      const [row] = await t.db
        .insert(profile)
        .values({ management: 'self', displayName: `Matara ${into === boosted ? 'boosted' : 'plain'} ${i}`, gender: 'woman', birthDate: '1994-04-04', countryCode: 'LK', region: 'Matara', city: 'Matara', occupation: 'Teacher', education: 'BEd', heightCm: 160, maritalStatus: 'never_married', bio: 'Test only: a profile to fill the list.', adultDeclaredAt: new Date() })
        .returning({ id: profile.id });
      await t.db.update(profile).set({ status: 'published' }).where(eq(profile.id, row!.id));
      into.push(row!.id);
    }
  }
  const list = async (query = '') => {
    const pages: Page[] = [];
    let cursor: string | null = null;
    do {
      const page: Page = ok(await seeker.client.get(`/api/v1/discover?location=sri_lanka&regions=Matara${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`));
      pages.push(page);
      cursor = page.nextCursor;
    } while (cursor);
    return pages;
  };
  const slotsOf = (page: Page) => page.profiles.filter((card) => card.tier === 'boosted').map((card) => card.id);

  before(async () => {
    seeker = await publishedMember('Seeker', 'man');
    // The boosted ones are the oldest: without a place at the top they would come last.
    await matara(7, boosted);
    await matara(50, plain);
    for (const profileId of boosted) {
      const [event] = await t.db.insert(entitlementEvent).values({ profileId, kind: 'grant', planId: 'premium_3m', startsAt: inDays(-1), endsAt: inDays(89), includedBoosts: 1 }).returning();
      await t.db.insert(profilePromotion).values({ profileId, kind: 'boost', source: 'included', entitlementEventId: event!.id, startsAt: inDays(-1), endsAt: inDays(6) });
    }
  });

  test('with seven boosted profiles no page has more than three, at its top, and nobody comes twice', async () => {
    const pages = await list();
    assert.deepEqual(pages.map((page) => page.profiles.length), [20, 20, 17]);
    assert.deepEqual(pages.map((page) => slotsOf(page).length), [3, 3, 1]);
    for (const page of pages) assert.deepEqual(page.profiles.slice(0, slotsOf(page).length).map((c) => c.id), slotsOf(page), 'at the top');
    const seen = pages.flatMap((page) => page.profiles.map((card) => card.id));
    assert.deepEqual([...seen].sort(), [...boosted, ...plain].sort(), 'everyone once');
    // The same page asked for again is the same page.
    const again: Page = ok(await seeker.client.get('/api/v1/discover?location=sri_lanka&regions=Matara'));
    const next = `/api/v1/discover?location=sri_lanka&regions=Matara&cursor=${encodeURIComponent(again.nextCursor!)}`;
    assert.deepEqual(slotsOf(ok(await seeker.client.get(next))), slotsOf(ok(await seeker.client.get(next))));
  });

  test('over many views each gets a fair share of the first page', async () => {
    const VIEWS = 210;
    const times = new Map(boosted.map((id) => [id, 0]));
    for (let i = 0; i < VIEWS; i += 1) {
      const page: Page = ok(await seeker.client.get('/api/v1/discover?location=sri_lanka&regions=Matara'));
      const slots = slotsOf(page);
      assert.equal(slots.length, 3);
      assert.equal(new Set(page.profiles.map((c) => c.id)).size, page.profiles.length);
      for (const id of slots) times.set(id, times.get(id)! + 1);
    }
    // 90 each on average (standard deviation 7): 55 to 125 is five standard deviations either way.
    for (const n of times.values()) assert.ok(n >= 55 && n <= 125, `shares: ${[...times.values()].join(', ')}`);
  });

  test('a boosted profile whose place in the sort comes sooner is shown there, once, without the label', async () => {
    // The newest of all is boosted too; with 8 for 3 places it is often not in a slot on the first page.
    const [newest] = await (async () => {
      const ids: string[] = [];
      await matara(1, ids);
      return ids;
    })();
    const [event] = await t.db.insert(entitlementEvent).values({ profileId: newest!, kind: 'grant', planId: 'premium_3m', startsAt: inDays(-1), endsAt: inDays(89), includedBoosts: 1 }).returning();
    await t.db.insert(profilePromotion).values({ profileId: newest!, kind: 'boost', source: 'included', entitlementEventId: event!.id, startsAt: inDays(-1), endsAt: inDays(6) });
    let ordinary = 0;
    for (let i = 0; i < 25; i += 1) {
      const pages = await list();
      const cards = pages.flatMap((page) => page.profiles).filter((card) => card.id === newest);
      assert.equal(cards.length, 1);
      assert.ok(pages[0]!.profiles.some((card) => card.id === newest), 'a Boost never makes a profile come later');
      assert.ok(pages.every((page) => slotsOf(page).length <= 3));
      if (cards[0]!.tier === 'standard') ordinary += 1;
    }
    assert.ok(ordinary > 0 && ordinary < 25, String(ordinary));
    await t.db.update(profile).set({ status: 'paused' }).where(eq(profile.id, newest!));
  });

  test('other sorts take no notice of Boosts', async () => {
    for (const sort of ['age_asc', 'age_desc', 'name', 'district']) {
      const pages = await list(`&sort=${sort}`);
      const cards = pages.flatMap((page) => page.profiles);
      assert.ok(cards.every((card) => card.tier === 'standard'), sort);
      assert.equal(new Set(cards.map((card) => card.id)).size, 57, sort);
    }
    const byName = (await list('&sort=name'))[0]!.profiles.map((card) => card.id);
    assert.deepEqual(byName.slice(0, 7), boosted, 'in the order of their names');
  });

  test('only profiles that match, and never a blocked one', async () => {
    await t.db.update(profile).set({ occupation: 'Doctor' }).where(eq(profile.id, boosted[0]!));
    const doctors: Page = ok(await seeker.client.get('/api/v1/discover?location=sri_lanka&regions=Matara&q=Doctor'));
    assert.deepEqual(doctors.profiles.map((card) => [card.id, card.tier]), [[boosted[0], 'boosted']]);
    ok(await seeker.client.post(`/api/v1/profiles/${seeker.profileId}/blocks`, { profileId: boosted[0] }), 201);
    assert.deepEqual(ok(await seeker.client.get('/api/v1/discover?location=sri_lanka&regions=Matara&q=Doctor')).profiles, []);
    for (let i = 0; i < 10; i += 1) assert.ok(!slotsOf((await list())[0]!).includes(boosted[0]!));
  });

  test('a Featured profile is in the carousel, not in the whole list as well; a search still finds it', async () => {
    const featured = boosted[1]!;
    ok(await owner.post(`/api/admin/owner/profiles/${featured}/feature`, {}), 201);
    const carousel: Page = ok(await seeker.client.get('/api/v1/discover/featured'));
    assert.ok(carousel.profiles.some((card) => card.id === featured && card.tier === 'featured'));
    const everyone: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Page = ok(await seeker.client.get(`/api/v1/discover${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`));
      assert.ok(slotsOf(page).length <= 3);
      everyone.push(...page.profiles.map((card) => card.id));
      cursor = page.nextCursor;
    } while (cursor);
    assert.ok(!everyone.includes(featured));
    assert.equal(new Set(everyone).size, everyone.length);
    assert.ok((await list()).flatMap((page) => page.profiles).some((card) => card.id === featured), 'found with a filter on');
  });
});
