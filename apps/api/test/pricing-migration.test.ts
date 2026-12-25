/**
 * Pricing v1.1, phase pr-1 (drizzle/0041 to 0043) on a database that is already in use: prices the owner changed, a plan
 * the owner added, a running plan and an open payment. New members get the new catalogue; nobody loses what they bought.
 */
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

const migrations = fileURLToPath(new URL('../drizzle', import.meta.url));
const client = new PGlite();
const db = drizzle({ client });
const rows = async (query: string) => (await client.query<Record<string, unknown>>(query)).rows;
const profileId = '00000000-0000-4000-8000-000000000001';
const [lowId, highId, interestId, connectionId] = [2, 3, 4, 5].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
let folder: string;
let eventBefore: Record<string, unknown>;

before(async () => {
  // The migrations as they were before this phase.
  folder = mkdtempSync(join(tmpdir(), 'fh-migrations-'));
  cpSync(migrations, folder, { recursive: true });
  const journalFile = join(folder, 'meta/_journal.json');
  const journal = JSON.parse(readFileSync(journalFile, 'utf8'));
  journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= 40);
  writeFileSync(journalFile, JSON.stringify(journal));
  await migrate(db, { migrationsFolder: folder });

  await client.exec(`
    insert into auth_user (id, name, email) values ('payer', 'Payer', 'payer@example.test');
    insert into auth_user (id, name, email) values ('unasked', 'Unasked', 'unasked@example.test');
    insert into member_account (user_id, residence_country) values ('payer', 'GB'), ('unasked', null);
    update payment_channel_setting set enabled = true, instructions = 'TEST ONLY PayPal details' where channel = 'paypal';
    insert into profile (id, management) values ('${profileId}', 'self');
    update price_version set effective_to = now() where plan_id = 'starter_1m' and residence_band = 'local' and effective_to is null;
    insert into price_version (plan_id, residence_band, currency, amount_minor, effective_from) values ('starter_1m', 'local', 'LKR', 250000, now());
    insert into plan (id, name, tier, level, term_months, daily_request_cap) values ('yearly', 'Yearly', 'premium', 3, 12, 30), ('one_month', 'One month', 'starter', 1, 1, 5);
    insert into entitlement_event (profile_id, kind, plan_id, starts_at, ends_at, daily_request_cap, monthly_request_cap)
      values ('${profileId}', 'grant', 'starter_1m', now() - interval '3 days', now() + interval '28 days', 5, 30);
    insert into payment_submission (profile_id, payer_user_id, product, price_version_id, plan_id, currency, amount_minor, reference, channel, term_months, daily_request_cap)
      select '${profileId}', 'payer', 'plan', id, 'premium_3m', 'LKR', amount_minor, 'FHOLDPLAN', 'lkr_bank_transfer', 3, 30
        from price_version where plan_id = 'premium_3m' and residence_band = 'local' and effective_to is null;
    insert into payment_submission (profile_id, payer_user_id, product, currency, amount_minor, reference, channel, duration_hours)
      values ('${profileId}', 'payer', 'boost', 'LKR', 70000, 'FHOLDBOOST', 'lkr_bank_transfer', 24);
    insert into payment_submission (profile_id, payer_user_id, product, currency, amount_minor, reference, channel, duration_hours, status, proof_key, settlement_ref, reviewed_at)
      values ('${profileId}', 'payer', 'boost', 'LKR', 70000, 'FHPAIDBOOST', 'lkr_bank_transfer', 24, 'approved', 'k', 'OLD-1', now());
    insert into profile_promotion (profile_id, kind, starts_at, ends_at, payment_submission_id)
      select profile_id, 'boost', now(), now() + interval '24 hours', id from payment_submission where reference = 'FHPAIDBOOST';
    insert into profile_promotion (profile_id, kind, starts_at, ends_at) values ('${profileId}', 'featured', now(), now() + interval '7 days');
  `);
  // Two connected profiles from before phase pr-4, one of which had agreed to show the other its social links.
  await client.exec(`
    insert into profile (id, management) values ('${lowId}', 'self'), ('${highId}', 'self');
    insert into private_contact (profile_id, person, kind, platform, value, share_with_connections) values
      ('${lowId}', 'candidate', 'social', 'instagram', 'low.one', true), ('${lowId}', 'candidate', 'social', 'facebook', 'low.two', false);
    insert into interest (id, sender_profile_id, receiver_profile_id, status, share_consent_version, responded_at)
      values ('${interestId}', '${lowId}', '${highId}', 'accepted', 'sharing-v3', now());
    insert into connection (id, interest_id, profile_low, profile_high) values ('${connectionId}', '${interestId}', '${lowId}', '${highId}');
    insert into share_grant (connection_id, owner_profile_id, category, status, decided_at) values
      ('${connectionId}', '${lowId}', 'social', 'granted', now()), ('${connectionId}', '${highId}', 'social', 'requested', null);
  `);
  // Four candidates who were getting their profile back with the ownership fee of 2 Dec 2026 (0034), before phase pr-6.
  for (const [n, name] of ['noreceipt', 'receipt', 'ready', 'paid'].entries()) {
    const id = `00000000-0000-4000-8000-0000000000a${n}`;
    await client.exec(`
      insert into auth_user (id, name, email, phone_number, phone_number_verified) values ('${name}', '${name}', '${name}@example.test', '+9477888000${n}', ${name === 'ready'});
      insert into member_account (user_id, residence_country) values ('${name}', 'LK');
      insert into verification_case (subject_user_id, document_type, status, with_selfie, reviewed_at) values ('${name}', 'nic', 'approved', true, now());
      insert into profile (id, management, candidate_user_id, display_name) values ('${id}', '${name === 'paid' ? 'self' : 'manager'}', '${name}', '${name}');`);
    const status = { noreceipt: 'awaiting_proof', receipt: 'pending_review', ready: 'pending_review', paid: 'approved' }[name];
    await client.exec(`
      insert into payment_submission (profile_id, payer_user_id, product, currency, amount_minor, reference, channel, status, proof_key, settlement_ref, reviewed_at)
        values ('${id}', '${name}', 'ownership', 'LKR', 150000, 'FHFEE-${name}', 'lkr_bank_transfer', '${status}',
                ${status === 'awaiting_proof' ? 'null' : `'k'`}, ${name === 'paid' ? `'FEE-1'` : 'null'}, ${name === 'paid' ? 'now()' : 'null'});
      insert into ownership_request (profile_id, candidate_user_id, reason, status, decided_at, payment_submission_id)
        select '${id}', '${name}', 'manager_removed', '${name === 'paid' ? 'approved' : 'open'}', ${name === 'paid' ? 'now()' : 'null'}, id
          from payment_submission where reference = 'FHFEE-${name}';`);
  }
  [eventBefore] = (await rows('select id, seq, starts_at, ends_at, daily_request_cap, monthly_request_cap from entitlement_event')) as [Record<string, unknown>];
  await migrate(db, { migrationsFolder: migrations });
});
after(() => rmSync(folder, { recursive: true, force: true }));

describe('moving a database in use to pricing v1.1', () => {
  test('the new prices replace the old ones, which stay as closed versions', async () => {
    assert.deepEqual(
      (await rows(`select plan_id, currency, amount_minor from price_version where effective_to is null order by plan_id, currency`)).map((r) => Object.values(r)),
      [
        ['premium_3m', 'LKR', 499000], ['premium_3m', 'USD', 3900],
        ['premium_6m', 'LKR', 849000], ['premium_6m', 'USD', 6900],
        ['starter_1m', 'LKR', 199000], ['starter_1m', 'USD', 1500],
      ],
    );
    const starter = await rows(`select amount_minor, effective_to is null as current from price_version where plan_id = 'starter_1m' and currency = 'LKR' order by effective_from`);
    assert.deepEqual(starter.map((r) => Object.values(r)), [[300000, false], [250000, false], [199000, true]]);
    assert.deepEqual(
      (await rows(`select product, currency, amount_minor, duration_hours, effective_to is null as current from product_price_version order by product, currency, effective_from`)).map((r) => Object.values(r)),
      [['boost', 'LKR', 70000, 24, false], ['boost', 'LKR', 69900, 168, true], ['boost', 'USD', 500, 168, true], ['ownership', 'LKR', 150000, null, false]],
    );
  });

  test('the three plans get their exact terms; a plan the owner added is never shorter than its months', async () => {
    assert.deepEqual(
      (await rows('select id, term_days, shortlist_limit, included_boosts from plan order by id')).map((r) => Object.values(r)),
      [['one_month', 31, null, 0], ['premium_3m', 90, null, 1], ['premium_6m', 180, null, 2], ['starter_1m', 30, 20, 0], ['yearly', 365, null, 0]],
    );
    assert.deepEqual(await rows(`select value from platform_setting where key = 'shortlist_limit'`), [{ value: 10 }]);
  });

  test('a running plan keeps its end date and its limits', async () => {
    const [event] = await rows('select id, seq, starts_at, ends_at, daily_request_cap, monthly_request_cap, shortlist_limit from entitlement_event');
    assert.deepEqual(event, { ...eventBefore, shortlist_limit: null });
    assert.deepEqual(await rows(`select app.shortlist_limit('${profileId}') as v`), [{ v: null }], 'bought when a plan had no shortlist limit');
  });

  test('a country given at an earlier checkout counts as declared, and PayPal waits for the owner’s confirmation', async () => {
    assert.deepEqual(
      (await rows('select user_id, residence_country, residence_status, residence_confirmed_at from member_account where user_id in (\'payer\', \'unasked\') order by user_id')).map((r) => Object.values(r)),
      [['payer', 'GB', 'declared', null], ['unasked', null, null, null]],
    );
    assert.deepEqual(await rows(`select enabled, instructions from payment_channel_setting where channel = 'paypal'`), [{ enabled: false, instructions: 'TEST ONLY PayPal details' }]);
  });

  test('payments already open keep their price and length', async () => {
    assert.deepEqual(
      (await rows('select reference, amount_minor, term_months, term_days, duration_hours, product_price_version_id from payment_submission where product::text <> \'ownership\' order by reference')).map((r) => Object.values(r)),
      [['FHOLDBOOST', 70000, null, null, 24, null], ['FHOLDPLAN', 850000, 3, null, null, null], ['FHPAIDBOOST', 70000, null, null, 24, null]],
    );
  });

  test('pr-4: social links are off for everyone, the end of what was shown is logged, contact details are untouched', async () => {
    assert.deepEqual(await rows('select count(*)::int as n from profile where show_social_links'), [{ n: 0 }]);
    assert.deepEqual(await rows('select category, status, count(*)::int as n from share_grant group by 1, 2'), [{ category: 'contact', status: 'granted', n: 2 }]);
    assert.deepEqual(await rows('select subject_profile_id as subject, recipient_profile_id as recipient, connection_id as conn, action, field_categories as cats from disclosure_event'), [
      { subject: lowId, recipient: highId, conn: connectionId, action: 'revoked', cats: ['candidate_social'] },
    ]);
    assert.deepEqual(await rows('select count(*)::int as n from private_contact where not share_with_connections'), [{ n: 0 }]);
  });

  test('pr-5: a Boost that runs says it was paid for and keeps its hours; Featured has no source; Boosts are on sale', async () => {
    assert.deepEqual(
      (await rows(`select kind, source, extract(epoch from ends_at - starts_at)::int / 3600 as hours, end_reason from profile_promotion order by kind`)).map((r) => Object.values(r)),
      [['boost', 'paid', 24, null], ['featured', null, 168, null]],
    );
    assert.deepEqual(await rows(`select value from platform_setting where key = 'boost_enabled'`), [{ value: 1 }]);
  });

  test('pr-6: open requests go on for free; an unpaid fee is cancelled, one with a receipt waits to be refunded, a past one stays', async () => {
    assert.deepEqual(
      (await rows(`select reference, status, settlement_ref from payment_submission where product = 'ownership' order by reference`)).map((r) => Object.values(r)),
      [['FHFEE-noreceipt', 'cancelled', null], ['FHFEE-paid', 'approved', 'FEE-1'], ['FHFEE-ready', 'pending_review', null], ['FHFEE-receipt', 'pending_review', null]],
    );
    // Only the candidate whose phone, selfie and document were all approved has the profile now.
    assert.deepEqual(
      (await rows(`select r.candidate_user_id as who, r.status, p.management from ownership_request r join profile p on p.id = r.profile_id order by 1`)).map((r) => Object.values(r)),
      [['noreceipt', 'open', 'manager'], ['paid', 'approved', 'self'], ['ready', 'approved', 'self'], ['receipt', 'open', 'manager']],
    );
    assert.deepEqual(await rows(`select recipient_user_id as who from notification_outbox where template = 'ownership_approved'`), [{ who: 'ready' }]);
  });
});
