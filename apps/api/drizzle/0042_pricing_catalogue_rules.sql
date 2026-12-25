-- Pricing v1.1, phase pr-1 (docs/PRICING-V1.1-PLAN.md; owner, 24 and 25 Dec 2026): the new prices, terms in exact days,
-- and shortlist limits per plan. 0041 adds the columns and product_price_version; 0043 drops what this replaces.
-- Nothing already bought changes: running plans keep their end date and limits, and payments already started keep the
-- price, length and limits they were quoted (a payment quoted in months still runs calendar months).

-- ===== Terms in exact days =============================================================================================
CREATE FUNCTION app.term_end(starts timestamptz, days integer) RETURNS timestamptz
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT starts + days * interval '24 hours' $$;
--> statement-breakpoint
-- A plan the owner added keeps at least the time its months promised. The three decided plans follow.
UPDATE plan SET term_days = least(730, ceil(term_months * 365 / 12.0))::smallint;
--> statement-breakpoint
UPDATE plan SET term_days = v.term_days, shortlist_limit = v.shortlist_limit, included_boosts = v.included_boosts, updated_at = now()
  FROM (VALUES ('starter_1m', 30, 20, 0), ('premium_3m', 90, NULL, 1), ('premium_6m', 180, NULL, 2))
    AS v (id, term_days, shortlist_limit, included_boosts)
  WHERE plan.id = v.id;
--> statement-breakpoint
-- ===== Prices ==========================================================================================================

-- clock_timestamp(), not now(): on a new database every migration runs in one transaction, and a version must close
-- after it opened. A price that is already right is left alone.
DO $$
  DECLARE
    v record;
    cur price_version%ROWTYPE;
    at_time timestamptz;
  BEGIN
    FOR v IN SELECT * FROM (VALUES
      ('starter_1m', 'local', 'LKR', 199000), ('starter_1m', 'diaspora', 'USD', 1500),
      ('premium_3m', 'local', 'LKR', 499000), ('premium_3m', 'diaspora', 'USD', 3900),
      ('premium_6m', 'local', 'LKR', 849000), ('premium_6m', 'diaspora', 'USD', 6900)
    ) AS p (plan_id, band, currency, amount)
    LOOP
      CONTINUE WHEN NOT EXISTS (SELECT 1 FROM plan WHERE id = v.plan_id);
      SELECT * INTO cur FROM price_version
        WHERE plan_id = v.plan_id AND residence_band = v.band::residence_band AND effective_to IS NULL;
      CONTINUE WHEN FOUND AND cur.amount_minor = v.amount;
      at_time := clock_timestamp();
      UPDATE price_version SET effective_to = at_time WHERE id = cur.id;
      INSERT INTO price_version (plan_id, residence_band, currency, amount_minor, effective_from)
        VALUES (v.plan_id, v.band::residence_band, v.currency::currency, v.amount, at_time);
    END LOOP;
  END
  $$;
--> statement-breakpoint
-- Boost and ownership prices become versions too. The ownership fee keeps its price until takeover becomes free (pr-6).
INSERT INTO product_price_version (product, currency, amount_minor, duration_hours, effective_from, created_by_user_id)
  SELECT product, currency, amount_minor, duration_hours, updated_at, updated_by_user_id FROM product_price;
--> statement-breakpoint
DO $$
  DECLARE
    v record;
    cur product_price_version%ROWTYPE;
    at_time timestamptz;
  BEGIN
    FOR v IN SELECT * FROM (VALUES ('LKR', 69900), ('USD', 500)) AS p (currency, amount)
    LOOP
      SELECT * INTO cur FROM product_price_version
        WHERE product = 'boost' AND currency = v.currency::currency AND effective_to IS NULL;
      CONTINUE WHEN FOUND AND cur.amount_minor = v.amount AND cur.duration_hours = 168;
      at_time := clock_timestamp();
      UPDATE product_price_version SET effective_to = at_time WHERE id = cur.id;
      INSERT INTO product_price_version (product, currency, amount_minor, duration_hours, effective_from)
        VALUES ('boost', v.currency::currency, v.amount, 168, at_time);
    END LOOP;
  END
  $$;
--> statement-breakpoint
-- Versions are never edited or deleted, only closed (as price_version, 0003). Deleting the account that set a price may
-- still clear its name.
CREATE FUNCTION app.product_price_version_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'price versions are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (NEW.id, NEW.product, NEW.currency, NEW.amount_minor, NEW.duration_hours, NEW.effective_from, NEW.created_at)
         IS DISTINCT FROM
       (OLD.id, OLD.product, OLD.currency, OLD.amount_minor, OLD.duration_hours, OLD.effective_from, OLD.created_at)
       OR (OLD.effective_to IS NOT NULL AND NEW.effective_to IS DISTINCT FROM OLD.effective_to)
       OR (NEW.created_by_user_id IS NOT NULL AND NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id) THEN
      RAISE EXCEPTION 'a price version can only be closed; add a new version instead'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER product_price_version_immutable BEFORE UPDATE OR DELETE ON product_price_version
  FOR EACH ROW EXECUTE FUNCTION app.product_price_version_guard();
--> statement-breakpoint
ALTER TABLE product_price_version ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON product_price_version TO fh_app;
--> statement-breakpoint
-- Prices are public; only app.set_product_price writes them.
CREATE POLICY product_price_version_select ON product_price_version FOR SELECT TO fh_app USING (true);
--> statement-breakpoint
-- As 0032, now closing the current version and adding a new one. NULL amount stops selling in that currency.
CREATE OR REPLACE FUNCTION app.set_product_price(p_product payment_product, p_currency currency, p_amount integer, p_hours integer)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    cur product_price_version%ROWTYPE;
    hours integer := CASE WHEN p_product = 'boost' THEN p_hours END;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO cur FROM product_price_version
      WHERE product = p_product AND currency = p_currency AND effective_to IS NULL FOR UPDATE;
    IF FOUND THEN
      IF cur.amount_minor = p_amount AND cur.duration_hours IS NOT DISTINCT FROM hours THEN
        RETURN;
      END IF;
      UPDATE product_price_version SET effective_to = now() WHERE id = cur.id;
    END IF;
    IF p_amount IS NOT NULL THEN
      INSERT INTO product_price_version (product, currency, amount_minor, duration_hours, effective_from, created_by_user_id)
        VALUES (p_product, p_currency, p_amount, hours, now(), app.user_id());
    END IF;
  END
  $$;
--> statement-breakpoint
-- ===== The shortlist ===================================================================================================

-- Without a plan: 10 (was 20). The owner can still change it on the Rules screen.
UPDATE platform_setting SET value = 10, updated_at = now() WHERE key = 'shortlist_limit';
--> statement-breakpoint
-- How many profiles a shortlist can hold now: the plan's limit as bought, or the rule without a plan. NULL: no limit.
CREATE FUNCTION app.shortlist_limit(p_profile uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT CASE WHEN app.has_active_entitlement(p_profile)
      THEN (SELECT shortlist_limit::integer FROM entitlement_event WHERE profile_id = p_profile ORDER BY seq DESC LIMIT 1)
      ELSE app.setting_int('shortlist_limit', 10) END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.shortlist_limit(uuid), app.product_price_version_guard() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.shortlist_limit(uuid) TO fh_app;
--> statement-breakpoint
-- As 0024, with each plan's own limit. Profiles saved above a limit stay; no more can be added.
CREATE OR REPLACE FUNCTION app.shortlist_add(p_owner uuid, p_target uuid) RETURNS void
  LANGUAGE plpgsql SET search_path = public, pg_catalog
  AS $$
  BEGIN
    IF NOT app.operates_profile(p_owner) THEN
      RAISE EXCEPTION 'shortlist_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_owner = p_target OR app.operates_profile(p_target) OR NOT app.can_browse(p_target) THEN
      RAISE EXCEPTION 'shortlist_target_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM app.lock_profiles(p_owner);
    IF EXISTS (SELECT 1 FROM shortlist WHERE owner_profile_id = p_owner AND target_profile_id = p_target) THEN
      RETURN;
    END IF;
    IF (SELECT count(*) FROM shortlist WHERE owner_profile_id = p_owner) >= app.shortlist_limit(p_owner) THEN
      RAISE EXCEPTION '%', CASE WHEN app.has_active_entitlement(p_owner) THEN 'shortlist_full_plan' ELSE 'shortlist_full' END
        USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO shortlist (owner_profile_id, target_profile_id) VALUES (p_owner, p_target);
  END
  $$;
--> statement-breakpoint
-- ===== Payments and plans copy what was bought ==========================================================================

-- As 0032, plus the length in days, the shortlist limit and the included boosts in the quote.
CREATE OR REPLACE FUNCTION app.start_payment(p_profile uuid, p_plan text, p_country text, p_channel payment_channel,
                                  p_refund_terms text, p_lost_days_ok boolean) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    open_payment payment_submission%ROWTYPE;
    wanted plan%ROWTYPE;
    price price_version%ROWTYPE;
    change jsonb;
    lost integer;
    new_id uuid;
  BEGIN
    IF app.user_id() IS NULL OR NOT app.operates_profile(p_profile) THEN
      RAISE EXCEPTION 'payment_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_refund_terms IS DISTINCT FROM 'refund-v1' THEN
      RAISE EXCEPTION 'payment_terms_unconfirmed' USING ERRCODE = 'check_violation';
    END IF;
    IF p_country IS NULL OR p_country !~ '^[A-Z]{2}$' THEN
      RAISE EXCEPTION 'payment_country_invalid' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM app.lock_profiles(p_profile);
    IF NOT EXISTS (SELECT 1 FROM profile WHERE id = p_profile AND status IN ('published', 'paused')) THEN
      RAISE EXCEPTION 'payment_profile_not_published' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO open_payment FROM payment_submission
      WHERE profile_id = p_profile AND product = 'plan' AND status IN ('awaiting_proof', 'pending_review', 'held');
    IF FOUND THEN
      IF open_payment.status = 'awaiting_proof' AND open_payment.payer_user_id = app.user_id()
         AND open_payment.plan_id = p_plan AND open_payment.channel = p_channel
         AND open_payment.declared_residence_country = p_country THEN
        RETURN open_payment.id;
      END IF;
      RAISE EXCEPTION 'payment_already_open' USING ERRCODE = 'unique_violation';
    END IF;
    change := app.plan_change(p_profile, p_plan);
    IF change->>'kind' = 'blocked' THEN
      RAISE EXCEPTION '%', CASE change->>'reason' WHEN 'downgrade' THEN 'plan_change_downgrade'
                                                  WHEN 'renewal_window' THEN 'plan_change_too_early'
                                                  ELSE 'plan_unavailable' END
        USING ERRCODE = 'check_violation';
    END IF;
    lost := (change->>'lostDays')::integer;
    IF lost > 0 AND p_lost_days_ok IS NOT TRUE THEN
      RAISE EXCEPTION 'payment_lost_days_unconfirmed' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO price FROM price_version
      WHERE plan_id = p_plan AND effective_to IS NULL AND effective_from <= now()
        AND residence_band = (CASE WHEN p_country = 'LK' THEN 'local' ELSE 'diaspora' END)::residence_band;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'payment_price_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    IF (price.currency = 'LKR') <> (p_channel = 'lkr_bank_transfer') THEN
      RAISE EXCEPTION 'payment_channel_currency' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM payment_channel_setting WHERE channel = p_channel AND enabled) THEN
      RAISE EXCEPTION 'payment_channel_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO wanted FROM plan WHERE id = p_plan;
    INSERT INTO payment_submission (profile_id, payer_user_id, price_version_id, plan_id, currency, amount_minor, reference,
        channel, declared_residence_country, plan_name, plan_level, term_days, daily_request_cap, monthly_request_cap,
        shortlist_limit, included_boosts, change_kind, lost_days_ack, refund_terms_version)
      VALUES (p_profile, app.user_id(), price.id, p_plan, price.currency, price.amount_minor, app.new_payment_reference(),
        p_channel, p_country, wanted.name, wanted.level, wanted.term_days, wanted.daily_request_cap,
        wanted.monthly_request_cap, wanted.shortlist_limit, wanted.included_boosts, change->>'kind', nullif(lost, 0), p_refund_terms)
      RETURNING id INTO new_id;
    UPDATE member_account SET residence_country = p_country WHERE user_id = app.user_id();
    RETURN new_id;
  END
  $$;
--> statement-breakpoint
-- As 0009 (renamed in 0032): the plan runs for the days quoted, with the limits quoted. A payment quoted in months, before
-- this change, still runs its calendar months.
CREATE OR REPLACE FUNCTION app.approve_plan_payment(p_payment uuid, p_settlement text, p_owner_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    pay payment_submission%ROWTYPE;
    item plan%ROWTYPE;
    settlement text := app.normalize_settlement(p_settlement);
    change jsonb;
    ent entitlement_event%ROWTYPE;
    quoted boolean;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF settlement IS NULL OR char_length(settlement) < 3 THEN
      RAISE EXCEPTION 'payment_settlement_required' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO pay FROM payment_submission WHERE id = p_payment FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'payment_not_found' USING ERRCODE = 'no_data_found';
    END IF;
    IF pay.status = 'approved' THEN
      IF pay.settlement_ref IS DISTINCT FROM settlement THEN
        RAISE EXCEPTION 'payment_already_decided' USING ERRCODE = 'check_violation';
      END IF;
      SELECT * INTO ent FROM entitlement_event WHERE payment_submission_id = p_payment AND kind IN ('grant', 'replace');
      RETURN jsonb_build_object('status', 'already_approved', 'entitlementId', ent.id, 'kind', ent.kind,
                                'startsAt', ent.starts_at, 'endsAt', ent.ends_at, 'lostDays', 0);
    END IF;
    IF pay.status NOT IN ('pending_review', 'held') THEN
      RAISE EXCEPTION '%', CASE WHEN pay.status = 'awaiting_proof' THEN 'payment_no_receipt' ELSE 'payment_already_decided' END
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM payment_submission WHERE settlement_ref = settlement AND id <> p_payment) THEN
      RAISE EXCEPTION 'payment_settlement_used' USING ERRCODE = 'unique_violation';
    END IF;
    IF pay.profile_id IS NULL
       OR NOT EXISTS (SELECT 1 FROM profile WHERE id = pay.profile_id AND status IN ('published', 'paused')) THEN
      RAISE EXCEPTION 'payment_profile_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM app.lock_profiles(pay.profile_id);
    change := app.plan_change(pay.profile_id, pay.plan_id, true);
    IF change->>'kind' = 'blocked' THEN
      RAISE EXCEPTION '%', CASE change->>'reason' WHEN 'downgrade' THEN 'plan_change_downgrade' ELSE 'plan_change_too_early' END
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO item FROM plan WHERE id = pay.plan_id;
    quoted := pay.term_days IS NOT NULL OR pay.term_months IS NOT NULL;
    INSERT INTO entitlement_event (profile_id, kind, plan_id, payment_submission_id, starts_at, ends_at,
                                   daily_request_cap, monthly_request_cap, shortlist_limit, included_boosts,
                                   actor_user_id, reason)
      VALUES (pay.profile_id, (CASE WHEN change->>'kind' = 'new' THEN 'grant' ELSE 'replace' END)::entitlement_kind,
              pay.plan_id, p_payment, now(),
              CASE WHEN pay.term_days IS NULL AND pay.term_months IS NOT NULL THEN app.plan_term_end(now(), pay.term_months)
                   ELSE app.term_end(now(), coalesce(pay.term_days, item.term_days)) END,
              CASE WHEN quoted THEN pay.daily_request_cap ELSE item.daily_request_cap END,
              CASE WHEN quoted THEN pay.monthly_request_cap ELSE item.monthly_request_cap END,
              CASE WHEN quoted THEN pay.shortlist_limit ELSE item.shortlist_limit END,
              CASE WHEN quoted THEN pay.included_boosts ELSE item.included_boosts END,
              app.user_id(), 'payment_approved')
      RETURNING * INTO ent;
    UPDATE payment_submission
      SET status = 'approved', settlement_ref = settlement, reviewed_by_user_id = app.user_id(), reviewed_at = now(),
          owner_note = coalesce(nullif(btrim(p_owner_note), ''), owner_note), updated_at = now()
      WHERE id = p_payment;
    PERFORM app.notify(pay.payer_user_id, 'payment.approved:' || p_payment, 'payment_approved',
      jsonb_build_object('reference', pay.reference, 'planName', coalesce(pay.plan_name, item.name),
                         'profileName', (SELECT display_name FROM profile WHERE id = pay.profile_id), 'endsAt', ent.ends_at));
    RETURN jsonb_build_object('status', 'approved', 'entitlementId', ent.id, 'kind', ent.kind, 'startsAt', ent.starts_at,
                              'endsAt', ent.ends_at, 'lostDays', (change->>'lostDays')::integer);
  END
  $$;
--> statement-breakpoint
-- As 0009, in exact days and with the plan's shortlist limit and boosts.
CREATE OR REPLACE FUNCTION app.grant_plan(p_profile uuid, p_plan text, p_days integer, p_reason text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    item plan%ROWTYPE;
    new_id uuid;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF nullif(btrim(p_reason), '') IS NULL THEN
      RAISE EXCEPTION 'payment_reason_required' USING ERRCODE = 'check_violation';
    END IF;
    IF p_days IS NOT NULL AND (p_days < 1 OR p_days > 400) THEN
      RAISE EXCEPTION 'plan_days_invalid' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO item FROM plan WHERE id = p_plan;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'plan_not_found' USING ERRCODE = 'no_data_found';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM profile WHERE id = p_profile AND status NOT IN ('deleted', 'engaged_or_married')) THEN
      RAISE EXCEPTION 'payment_profile_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM app.lock_profiles(p_profile);
    INSERT INTO entitlement_event (profile_id, kind, plan_id, starts_at, ends_at, daily_request_cap, monthly_request_cap,
                                   shortlist_limit, included_boosts, actor_user_id, reason)
      VALUES (p_profile, (CASE WHEN app.has_active_entitlement(p_profile) THEN 'replace' ELSE 'grant' END)::entitlement_kind,
              p_plan, now(),
              app.term_end(now(), coalesce(p_days, item.term_days)),
              item.daily_request_cap, item.monthly_request_cap, item.shortlist_limit, item.included_boosts, app.user_id(), btrim(p_reason))
      RETURNING id INTO new_id;
    RETURN new_id;
  END
  $$;
--> statement-breakpoint
-- As 0021, keeping the plan's shortlist limit and boosts too.
CREATE OR REPLACE FUNCTION app.unsuspend_profile_now(p_profile uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    p profile%ROWTYPE;
    e entitlement_event%ROWTYPE;
    paused interval;
  BEGIN
    PERFORM app.lock_profiles(p_profile);
    SELECT * INTO p FROM profile WHERE id = p_profile FOR UPDATE;
    IF NOT FOUND OR p.status <> 'suspended' THEN
      RETURN false;
    END IF;
    paused := now() - p.suspended_at;
    SELECT * INTO e FROM entitlement_event WHERE profile_id = p_profile ORDER BY seq DESC LIMIT 1;
    IF FOUND AND e.kind IN ('grant', 'replace') AND e.ends_at > p.suspended_at AND paused > interval '0' THEN
      INSERT INTO entitlement_event (profile_id, kind, plan_id, starts_at, ends_at, daily_request_cap, monthly_request_cap,
                                     shortlist_limit, included_boosts, actor_user_id, reason)
        VALUES (p_profile, 'replace', e.plan_id, e.starts_at, e.ends_at + paused, e.daily_request_cap, e.monthly_request_cap,
                e.shortlist_limit, e.included_boosts, app.user_id(), 'suspension_lifted');
    END IF;
    UPDATE profile
      SET status = coalesce(suspended_from, 'paused'), suspended_from = NULL, suspended_at = NULL, suspension_reason = NULL,
          suspended_with_account = false
      WHERE id = p_profile;
    RETURN true;
  END
  $$;
--> statement-breakpoint
-- As 0034, priced from the current version, which the payment remembers.
CREATE OR REPLACE FUNCTION app.start_product_payment(p_profile uuid, p_product payment_product, p_country text,
                                          p_channel payment_channel, p_refund_terms text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    open_payment payment_submission%ROWTYPE;
    request ownership_request%ROWTYPE;
    price product_price_version%ROWTYPE;
    blocked text;
    new_id uuid;
  BEGIN
    IF app.user_id() IS NULL OR NOT app.operates_profile(p_profile) THEN
      RAISE EXCEPTION 'payment_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_product NOT IN ('boost', 'ownership') THEN
      RAISE EXCEPTION 'product_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    IF p_refund_terms IS DISTINCT FROM 'refund-v1' THEN
      RAISE EXCEPTION 'payment_terms_unconfirmed' USING ERRCODE = 'check_violation';
    END IF;
    IF p_country IS NULL OR p_country !~ '^[A-Z]{2}$' THEN
      RAISE EXCEPTION 'payment_country_invalid' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM app.lock_profiles(p_profile);
    SELECT * INTO open_payment FROM payment_submission
      WHERE profile_id = p_profile AND product = p_product AND status IN ('awaiting_proof', 'pending_review', 'held');
    IF FOUND THEN
      IF open_payment.status = 'awaiting_proof' AND open_payment.payer_user_id = app.user_id()
         AND open_payment.channel = p_channel AND open_payment.declared_residence_country = p_country THEN
        RETURN open_payment.id;
      END IF;
      RAISE EXCEPTION 'payment_already_open' USING ERRCODE = 'unique_violation';
    END IF;
    IF p_product = 'boost' THEN
      blocked := app.boost_blocked(p_profile);
      IF blocked IS NOT NULL THEN
        RAISE EXCEPTION '%', 'boost_' || blocked USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      -- The ownership fee: only the candidate, for their own open request.
      SELECT * INTO request FROM ownership_request
        WHERE profile_id = p_profile AND status = 'open' AND candidate_user_id = app.user_id() FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'ownership_request_needed' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    SELECT * INTO price FROM product_price_version
      WHERE product = p_product AND effective_to IS NULL AND currency = (CASE WHEN p_country = 'LK' THEN 'LKR' ELSE 'USD' END)::currency;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'payment_price_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    IF (price.currency = 'LKR') <> (p_channel = 'lkr_bank_transfer') THEN
      RAISE EXCEPTION 'payment_channel_currency' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM payment_channel_setting WHERE channel = p_channel AND enabled) THEN
      RAISE EXCEPTION 'payment_channel_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO payment_submission (profile_id, payer_user_id, product, product_price_version_id, currency, amount_minor, reference, channel,
                                    declared_residence_country, duration_hours, refund_terms_version)
      VALUES (p_profile, app.user_id(), p_product, price.id, price.currency, price.amount_minor, app.new_payment_reference(),
              p_channel, p_country, price.duration_hours, p_refund_terms)
      RETURNING id INTO new_id;
    IF p_product = 'ownership' THEN
      UPDATE ownership_request SET payment_submission_id = new_id WHERE id = request.id;
    END IF;
    UPDATE member_account SET residence_country = p_country WHERE user_id = app.user_id();
    RETURN new_id;
  END
  $$;
--> statement-breakpoint
-- As 0032, plus the length in days. `termMonths` is only on payments quoted in months.
CREATE OR REPLACE FUNCTION app.owner_payments(p_status text, p_query text, p_profile uuid DEFAULT NULL, p_payment uuid DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    q text := nullif(upper(regexp_replace(coalesce(p_query, ''), '[^A-Za-z0-9]', '', 'g')), '');
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN coalesce((
      SELECT jsonb_agg(x.item ORDER BY x.waiting DESC, x.waiting_since, x.created_at DESC)
      FROM (
        SELECT s.status::text IN ('pending_review', 'held') AS waiting,
               CASE WHEN s.status::text IN ('pending_review', 'held') THEN coalesce(s.proof_submitted_at, s.created_at) END AS waiting_since,
               s.created_at,
               jsonb_build_object(
                 'id', s.id, 'product', s.product, 'durationHours', s.duration_hours,
                 'promotion', (SELECT jsonb_build_object('startsAt', pr.starts_at, 'endsAt', pr.ends_at, 'endedAt', pr.ended_at)
                               FROM profile_promotion pr WHERE pr.payment_submission_id = s.id),
                 'reference', s.reference, 'status', s.status, 'createdAt', s.created_at,
                 'proofSubmittedAt', s.proof_submitted_at, 'reviewedAt', s.reviewed_at,
                 'profile', jsonb_build_object('id', s.profile_id, 'displayName', p.display_name, 'countryCode', p.country_code,
                                               'deleted', coalesce(p.status = 'deleted', false)),
                 'payer', jsonb_build_object('userId', s.payer_user_id, 'name', nullif(u.name, ''),
                                             'email', CASE WHEN u.email LIKE '%.favoritehearts.invalid' THEN NULL ELSE u.email END,
                                             'phone', u.phone_number, 'deleted', coalesce(ma.status = 'deleted', false)),
                 'plan', jsonb_build_object('id', s.plan_id, 'name', coalesce(s.plan_name, pl.name),
                                            'level', coalesce(s.plan_level, pl.level), 'termMonths', s.term_months,
                                            'termDays', CASE WHEN s.term_months IS NULL THEN coalesce(s.term_days, pl.term_days) END,
                                            'shortlistLimit', s.shortlist_limit, 'includedBoosts', s.included_boosts),
                 'currency', s.currency, 'amountMinor', s.amount_minor, 'channel', s.channel,
                 'residenceCountry', s.declared_residence_country,
                 'residenceFlags', to_jsonb(array_remove(ARRAY[
                   CASE WHEN s.declared_residence_country IS NULL THEN 'no_country_declared' END,
                   CASE WHEN p.country_code IS NOT NULL AND p.country_code <> s.declared_residence_country
                        THEN 'profile_country_differs' END,
                   CASE WHEN u.phone_number IS NOT NULL AND (u.phone_number LIKE '+94%') <> (s.declared_residence_country = 'LK')
                        THEN 'phone_country_differs' END
                 ]::text[], NULL)),
                 'changeKind', s.change_kind, 'lostDays', s.lost_days_ack,
                 'proofCount', (SELECT count(*) FROM payment_proof pp WHERE pp.payment_id = s.id),
                 'settlementRef', s.settlement_ref, 'message', s.decision_note, 'ownerNote', s.owner_note,
                 'refundReason', s.refund_reason) AS item
        FROM payment_submission s
        LEFT JOIN profile p ON p.id = s.profile_id
        LEFT JOIN auth_user u ON u.id = s.payer_user_id
        LEFT JOIN member_account ma ON ma.user_id = s.payer_user_id
        LEFT JOIN plan pl ON pl.id = s.plan_id
        WHERE (p_payment IS NULL OR s.id = p_payment)
          AND (p_profile IS NULL OR s.profile_id = p_profile)
          AND (p_status IS NULL OR s.status::text = p_status)
          AND (q IS NULL OR upper(regexp_replace(s.reference, '[^A-Za-z0-9]', '', 'g')) = q
               OR upper(regexp_replace(coalesce(s.settlement_ref, ''), '[^A-Za-z0-9]', '', 'g')) = q)
        ORDER BY 1 DESC, 2, 3 DESC
        LIMIT 200
      ) x), '[]'::jsonb);
  END
  $$;
