-- Pricing v1.1, phase pr-3 (docs/PRICING-V1.1-PLAN.md; owner, 25 Dec 2026): the payer's country of residence decides the
-- currency. They declare it once; the owner confirms it at the first payment review and alone changes it later. No request
-- carries a country or a currency any more. A rejected payment can be sent again on the same reference and price. PayPal
-- stays off until the owner has confirmed the account.

-- ===== The country of residence ========================================================================================

-- As 0003, plus: residence changes only through the functions below, and a deleted account keeps none of it.
CREATE OR REPLACE FUNCTION app.member_account_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF NEW.status = 'deleted' THEN
      NEW.residence_country := NULL;
      NEW.residence_status := NULL;
      NEW.residence_confirmed_at := NULL;
      NEW.residence_confirmed_by_user_id := NULL;
      NEW.residence_note := NULL;
      NEW.residence_requested_country := NULL;
      NEW.residence_request_reason := NULL;
      NEW.residence_requested_at := NULL;
      NEW.residence_decline_reason := NULL;
    END IF;
    IF current_user <> 'fh_app' THEN RETURN NEW; END IF;
    IF NEW.user_id <> OLD.user_id THEN
      RAISE EXCEPTION 'member_account.user_id is fixed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT app.is_staff() THEN
      RAISE EXCEPTION 'only staff change an account status' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.max_managed_profiles IS DISTINCT FROM OLD.max_managed_profiles AND NOT app.is_owner() THEN
      RAISE EXCEPTION 'only the owner changes manager capacity' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (NEW.residence_country, NEW.residence_status, NEW.residence_confirmed_at, NEW.residence_confirmed_by_user_id,
        NEW.residence_note, NEW.residence_requested_country, NEW.residence_request_reason, NEW.residence_requested_at,
        NEW.residence_decline_reason)
       IS DISTINCT FROM (OLD.residence_country, OLD.residence_status, OLD.residence_confirmed_at,
        OLD.residence_confirmed_by_user_id, OLD.residence_note, OLD.residence_requested_country, OLD.residence_request_reason,
        OLD.residence_requested_at, OLD.residence_decline_reason) THEN
      RAISE EXCEPTION 'the country of residence is reviewed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
-- As 0024: registration may declare a country, never a confirmed one.
DROP POLICY member_account_insert ON member_account;
--> statement-breakpoint
CREATE POLICY member_account_insert ON member_account FOR INSERT TO fh_app
  WITH CHECK (user_id = app.user_id() AND status = 'active'
              AND max_managed_profiles = app.setting_int('default_manager_capacity', 3)
              AND residence_status IS NOT DISTINCT FROM (CASE WHEN residence_country IS NOT NULL THEN 'declared' END)::residence_status
              AND residence_confirmed_at IS NULL AND residence_confirmed_by_user_id IS NULL AND residence_note IS NULL
              AND residence_request_reason IS NULL AND residence_decline_reason IS NULL
              AND NOT app.flag('signups_paused'));
--> statement-breakpoint
-- Once, for an account that has no country yet (one made before it was asked at registration).
CREATE FUNCTION app.declare_residence(p_country text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    acct member_account%ROWTYPE;
  BEGIN
    IF p_country IS NULL OR p_country !~ '^[A-Z]{2}$' THEN
      RAISE EXCEPTION 'payment_country_invalid' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO acct FROM member_account WHERE user_id = app.user_id() AND status = 'active' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'account_not_found' USING ERRCODE = 'no_data_found';
    END IF;
    IF acct.residence_country = p_country THEN RETURN; END IF;
    IF acct.residence_country IS NOT NULL THEN
      RAISE EXCEPTION 'residence_already_declared' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE member_account SET residence_country = p_country, residence_status = 'declared', updated_at = now()
      WHERE user_id = acct.user_id;
  END
  $$;
--> statement-breakpoint
-- The member asks for another country, with a reason. The stored one stays until the owner decides.
CREATE FUNCTION app.request_residence_change(p_country text, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    acct member_account%ROWTYPE;
  BEGIN
    IF p_country IS NULL OR p_country !~ '^[A-Z]{2}$' THEN
      RAISE EXCEPTION 'payment_country_invalid' USING ERRCODE = 'check_violation';
    END IF;
    IF nullif(btrim(p_reason), '') IS NULL THEN
      RAISE EXCEPTION 'residence_reason_required' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO acct FROM member_account WHERE user_id = app.user_id() AND status = 'active' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'account_not_found' USING ERRCODE = 'no_data_found';
    END IF;
    IF acct.residence_country IS NULL THEN
      RAISE EXCEPTION 'residence_needed' USING ERRCODE = 'check_violation';
    END IF;
    IF acct.residence_status = 'change_requested' THEN
      RAISE EXCEPTION 'residence_change_waiting' USING ERRCODE = 'check_violation';
    END IF;
    IF acct.residence_country = p_country THEN
      RAISE EXCEPTION 'residence_same_country' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE member_account
      SET residence_status = 'change_requested', residence_requested_country = p_country,
          residence_request_reason = btrim(p_reason), residence_requested_at = now(), residence_decline_reason = NULL,
          updated_at = now()
      WHERE user_id = acct.user_id;
  END
  $$;
--> statement-breakpoint
-- The owner records where the member lives: confirming what they declared, correcting it, or accepting a change. Only the
-- result, who, when and a short note are kept; a request and its reason go. The member hears when the country changed or
-- when they had asked.
CREATE FUNCTION app.confirm_residence(p_user text, p_country text, p_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    acct member_account%ROWTYPE;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_country IS NULL OR p_country !~ '^[A-Z]{2}$' THEN
      RAISE EXCEPTION 'payment_country_invalid' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO acct FROM member_account WHERE user_id = p_user AND status <> 'deleted' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'account_not_found' USING ERRCODE = 'no_data_found';
    END IF;
    UPDATE member_account
      SET residence_country = p_country, residence_status = 'confirmed', residence_confirmed_at = now(),
          residence_confirmed_by_user_id = app.user_id(), residence_note = nullif(btrim(p_note), ''),
          residence_requested_country = NULL, residence_request_reason = NULL, residence_requested_at = NULL,
          residence_decline_reason = NULL, updated_at = now()
      WHERE user_id = p_user;
    IF acct.residence_country IS DISTINCT FROM p_country OR acct.residence_status = 'change_requested' THEN
      PERFORM app.notify(p_user, 'residence.confirmed:' || p_user || ':' || extract(epoch FROM clock_timestamp()), 'residence_confirmed',
        jsonb_build_object('country', p_country));
    END IF;
    RETURN jsonb_build_object('countryBefore', acct.residence_country, 'statusBefore', acct.residence_status);
  END
  $$;
--> statement-breakpoint
-- The owner keeps the stored country. The reason is shown to the member.
CREATE FUNCTION app.decline_residence_change(p_user text, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    acct member_account%ROWTYPE;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF nullif(btrim(p_reason), '') IS NULL THEN
      RAISE EXCEPTION 'payment_reason_required' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO acct FROM member_account WHERE user_id = p_user AND status <> 'deleted' FOR UPDATE;
    IF NOT FOUND OR acct.residence_status <> 'change_requested' THEN
      RAISE EXCEPTION 'residence_no_request' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE member_account
      SET residence_status = (CASE WHEN residence_confirmed_at IS NULL THEN 'declared' ELSE 'confirmed' END)::residence_status,
          residence_requested_country = NULL, residence_request_reason = NULL, residence_requested_at = NULL,
          residence_decline_reason = btrim(p_reason), updated_at = now()
      WHERE user_id = p_user;
    PERFORM app.notify(p_user, 'residence.declined:' || p_user || ':' || extract(epoch FROM clock_timestamp()), 'residence_declined',
      jsonb_build_object('country', acct.residence_country, 'requested', acct.residence_requested_country, 'reason', btrim(p_reason)));
  END
  $$;
--> statement-breakpoint
-- The country the signed-in payer pays by. No new payment starts without one, or while a change waits for the owner: the
-- money could arrive in the wrong currency.
CREATE FUNCTION app.payer_residence() RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    acct member_account%ROWTYPE;
  BEGIN
    SELECT * INTO acct FROM member_account WHERE user_id = app.user_id() FOR SHARE;
    IF acct.residence_country IS NULL THEN
      RAISE EXCEPTION 'residence_needed' USING ERRCODE = 'check_violation';
    END IF;
    IF acct.residence_status = 'change_requested' THEN
      RAISE EXCEPTION 'residence_change_waiting' USING ERRCODE = 'check_violation';
    END IF;
    RETURN acct.residence_country;
  END
  $$;
--> statement-breakpoint
-- ===== Starting and approving a payment ================================================================================

DROP FUNCTION app.start_payment(uuid, text, text, payment_channel, text, boolean);
--> statement-breakpoint
-- As 0045; the country comes from the account.
CREATE FUNCTION app.start_payment(p_profile uuid, p_plan text, p_channel payment_channel,
                                  p_refund_terms text, p_lost_days_ok boolean) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    open_payment payment_submission%ROWTYPE;
    wanted plan%ROWTYPE;
    price price_version%ROWTYPE;
    change jsonb;
    lost integer;
    home text;
    new_id uuid;
  BEGIN
    IF app.user_id() IS NULL OR NOT app.operates_profile(p_profile) THEN
      RAISE EXCEPTION 'payment_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_refund_terms IS DISTINCT FROM 'refund-v1' THEN
      RAISE EXCEPTION 'payment_terms_unconfirmed' USING ERRCODE = 'check_violation';
    END IF;
    home := app.payer_residence();
    PERFORM app.lock_profiles(p_profile);
    IF NOT EXISTS (SELECT 1 FROM profile WHERE id = p_profile AND status IN ('published', 'paused')) THEN
      RAISE EXCEPTION 'payment_profile_not_published' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO open_payment FROM payment_submission
      WHERE profile_id = p_profile AND product = 'plan' AND status IN ('awaiting_proof', 'pending_review', 'held');
    IF FOUND THEN
      IF open_payment.status = 'awaiting_proof' AND open_payment.payer_user_id = app.user_id()
         AND open_payment.plan_id = p_plan AND open_payment.channel = p_channel
         AND open_payment.declared_residence_country = home THEN
        RETURN open_payment.id;
      END IF;
      RAISE EXCEPTION 'payment_already_open' USING ERRCODE = 'unique_violation';
    END IF;
    change := app.plan_change(p_profile, p_plan);
    IF change->>'kind' = 'blocked' THEN
      RAISE EXCEPTION '%', CASE change->>'reason' WHEN 'downgrade' THEN 'plan_change_downgrade'
                                                  WHEN 'renewal_window' THEN 'plan_change_too_early'
                                                  WHEN 'renewal_waiting' THEN 'plan_change_renewal_waiting'
                                                  ELSE 'plan_unavailable' END
        USING ERRCODE = 'check_violation';
    END IF;
    lost := (change->>'lostDays')::integer;
    IF lost > 0 AND p_lost_days_ok IS NOT TRUE THEN
      RAISE EXCEPTION 'payment_lost_days_unconfirmed' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO price FROM price_version
      WHERE plan_id = p_plan AND effective_to IS NULL AND effective_from <= now()
        AND residence_band = (CASE WHEN home = 'LK' THEN 'local' ELSE 'diaspora' END)::residence_band;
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
        shortlist_limit, included_boosts, change_kind, lost_days_ack, lost_value_ack, refund_terms_version)
      VALUES (p_profile, app.user_id(), price.id, p_plan, price.currency, price.amount_minor, app.new_payment_reference(),
        p_channel, home, wanted.name, wanted.level, wanted.term_days, wanted.daily_request_cap,
        wanted.monthly_request_cap, wanted.shortlist_limit, wanted.included_boosts, change->>'kind', nullif(lost, 0),
        CASE WHEN lost > 0 THEN change->'lostValues' END, p_refund_terms)
      RETURNING id INTO new_id;
    RETURN new_id;
  END
  $$;
--> statement-breakpoint
DROP FUNCTION app.start_product_payment(uuid, payment_product, text, payment_channel, text);
--> statement-breakpoint
-- As 0042; the country comes from the account.
CREATE FUNCTION app.start_product_payment(p_profile uuid, p_product payment_product, p_channel payment_channel, p_refund_terms text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    open_payment payment_submission%ROWTYPE;
    request ownership_request%ROWTYPE;
    price product_price_version%ROWTYPE;
    blocked text;
    home text;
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
    home := app.payer_residence();
    PERFORM app.lock_profiles(p_profile);
    SELECT * INTO open_payment FROM payment_submission
      WHERE profile_id = p_profile AND product = p_product AND status IN ('awaiting_proof', 'pending_review', 'held');
    IF FOUND THEN
      IF open_payment.status = 'awaiting_proof' AND open_payment.payer_user_id = app.user_id()
         AND open_payment.channel = p_channel AND open_payment.declared_residence_country = home THEN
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
      WHERE product = p_product AND effective_to IS NULL AND currency = (CASE WHEN home = 'LK' THEN 'LKR' ELSE 'USD' END)::currency;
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
              p_channel, home, price.duration_hours, p_refund_terms)
      RETURNING id INTO new_id;
    IF p_product = 'ownership' THEN
      UPDATE ownership_request SET payment_submission_id = new_id WHERE id = request.id;
    END IF;
    RETURN new_id;
  END
  $$;
--> statement-breakpoint
-- As 0032: approval needs the payer's country confirmed, and the payment in that country's currency. A confirmed country in
-- the other currency means a new payment at the right price; money already received is refunded.
CREATE OR REPLACE FUNCTION app.approve_payment(p_payment uuid, p_settlement text, p_owner_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    pay payment_submission%ROWTYPE;
    acct member_account%ROWTYPE;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO pay FROM payment_submission WHERE id = p_payment FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'payment_not_found' USING ERRCODE = 'no_data_found';
    END IF;
    IF pay.status IN ('pending_review', 'held') THEN
      SELECT * INTO acct FROM member_account WHERE user_id = pay.payer_user_id FOR SHARE;
      IF acct.residence_status IS DISTINCT FROM 'confirmed' THEN
        RAISE EXCEPTION 'payment_residence_unconfirmed' USING ERRCODE = 'check_violation';
      END IF;
      IF (pay.currency = 'LKR') <> (acct.residence_country = 'LK') THEN
        RAISE EXCEPTION 'payment_residence_currency' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    IF pay.product <> 'plan' THEN
      RETURN app.approve_product_payment(p_payment, p_settlement, p_owner_note);
    END IF;
    RETURN app.approve_plan_payment(p_payment, p_settlement, p_owner_note);
  END
  $$;
--> statement-breakpoint
-- ===== Sending a rejected payment again =================================================================================

-- For the payer, and for the owner's rejection email: the same reference and price stay good while no other payment for the
-- same thing is open or was approved since, the plan change is still allowed (and loses no more days than the member
-- accepted), and the payer still pays in that currency.
CREATE FUNCTION app.can_resubmit_payment(p_payment uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    pay payment_submission%ROWTYPE;
    home text;
    change jsonb;
  BEGIN
    SELECT * INTO pay FROM payment_submission WHERE id = p_payment;
    IF NOT FOUND OR pay.status <> 'rejected' OR pay.profile_id IS NULL
       OR NOT (app.is_owner() OR (pay.payer_user_id IS NOT DISTINCT FROM app.user_id() AND app.operates_profile(pay.profile_id)))
       OR (SELECT count(*) FROM payment_proof WHERE payment_id = p_payment) >= 5
       OR EXISTS (SELECT 1 FROM payment_submission s
                  WHERE s.profile_id = pay.profile_id AND s.product = pay.product AND s.id <> pay.id
                    AND (s.status IN ('awaiting_proof', 'pending_review', 'held')
                         OR (s.status IN ('approved', 'refunded') AND s.reviewed_at >= pay.reviewed_at))) THEN
      RETURN false;
    END IF;
    SELECT residence_country INTO home FROM member_account WHERE user_id = pay.payer_user_id;
    IF home IS NULL OR (pay.currency = 'LKR') <> (home = 'LK') THEN
      RETURN false;
    END IF;
    IF pay.product = 'boost' THEN
      RETURN app.boost_blocked(pay.profile_id) IS NULL;
    END IF;
    IF pay.product = 'ownership' THEN
      RETURN EXISTS (SELECT 1 FROM ownership_request
                     WHERE profile_id = pay.profile_id AND status = 'open' AND candidate_user_id = pay.payer_user_id);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM profile WHERE id = pay.profile_id AND status IN ('published', 'paused')) THEN
      RETURN false;
    END IF;
    change := app.plan_change(pay.profile_id, pay.plan_id, true, p_payment);
    RETURN change->>'kind' <> 'blocked'
      AND NOT (change->>'kind' = 'renewal' AND pay.change_kind IS DISTINCT FROM 'renewal')
      AND (change->>'lostDays')::integer <= coalesce(pay.lost_days_ack, 0);
  END
  $$;
--> statement-breakpoint
-- As 0009, plus a rejected payment sent again. Its first receipt counts from now, so one sent after the plan ended cannot
-- bring back the 72 hours.
CREATE OR REPLACE FUNCTION app.attach_payment_proof(p_payment uuid, p_key text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    pay payment_submission%ROWTYPE;
  BEGIN
    SELECT * INTO pay FROM payment_submission WHERE id = p_payment FOR UPDATE;
    IF NOT FOUND OR pay.payer_user_id IS DISTINCT FROM app.user_id() THEN
      RAISE EXCEPTION 'payment_not_found' USING ERRCODE = 'no_data_found';
    END IF;
    IF pay.profile_id IS NULL OR NOT app.operates_profile(pay.profile_id) THEN
      RAISE EXCEPTION 'payment_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF pay.status = 'rejected' THEN
      PERFORM app.lock_profiles(pay.profile_id);
    END IF;
    IF pay.status NOT IN ('awaiting_proof', 'pending_review', 'held') AND NOT app.can_resubmit_payment(p_payment) THEN
      RAISE EXCEPTION 'payment_closed' USING ERRCODE = 'check_violation';
    END IF;
    IF (SELECT count(*) FROM payment_proof WHERE payment_id = p_payment) >= 5 THEN
      RAISE EXCEPTION 'payment_proof_limit' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO payment_proof (payment_id, object_key, uploaded_by_user_id) VALUES (p_payment, p_key, app.user_id());
    UPDATE payment_submission
      SET proof_key = p_key, status = 'pending_review', updated_at = now(),
          proof_submitted_at = CASE WHEN pay.status = 'rejected' THEN now() ELSE coalesce(proof_submitted_at, now()) END,
          reviewed_at = CASE WHEN pay.status <> 'rejected' THEN reviewed_at END,
          reviewed_by_user_id = CASE WHEN pay.status <> 'rejected' THEN reviewed_by_user_id END
      WHERE id = p_payment;
    IF pay.status = 'rejected' AND pay.product = 'ownership' THEN
      UPDATE ownership_request SET payment_submission_id = p_payment WHERE profile_id = pay.profile_id AND status = 'open';
    END IF;
  END
  $$;
--> statement-breakpoint
-- As 0009: a payment can be rejected more than once, so each rejection has its own email, which says whether the same
-- reference can be used again.
CREATE OR REPLACE FUNCTION app.reject_payment(p_payment uuid, p_reason text, p_owner_note text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    pay payment_submission%ROWTYPE;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF nullif(btrim(p_reason), '') IS NULL THEN
      RAISE EXCEPTION 'payment_reason_required' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO pay FROM payment_submission WHERE id = p_payment FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'payment_not_found' USING ERRCODE = 'no_data_found';
    END IF;
    IF pay.status NOT IN ('awaiting_proof', 'pending_review', 'held') THEN
      RAISE EXCEPTION 'payment_already_decided' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE payment_submission
      SET status = 'rejected', decision_note = btrim(p_reason), reviewed_by_user_id = app.user_id(), reviewed_at = now(),
          owner_note = coalesce(nullif(btrim(p_owner_note), ''), owner_note), updated_at = now()
      WHERE id = p_payment;
    PERFORM app.notify(pay.payer_user_id,
      'payment.rejected:' || p_payment || ':' || (SELECT count(*) FROM payment_proof WHERE payment_id = p_payment), 'payment_rejected',
      jsonb_build_object('reference', pay.reference, 'planName', pay.plan_name, 'reason', btrim(p_reason),
                         'canResubmit', app.can_resubmit_payment(p_payment)));
  END
  $$;
--> statement-breakpoint
-- As 0045, plus the payer's country of residence as it stands now (`residenceCountry` is the payment's own).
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
                 'residence', CASE WHEN ma.user_id IS NOT NULL AND ma.status <> 'deleted' THEN jsonb_build_object(
                   'country', ma.residence_country, 'status', ma.residence_status, 'confirmedAt', ma.residence_confirmed_at,
                   'confirmedBy', (SELECT nullif(cu.name, '') FROM auth_user cu WHERE cu.id = ma.residence_confirmed_by_user_id),
                   'note', ma.residence_note, 'requestedCountry', ma.residence_requested_country,
                   'requestReason', ma.residence_request_reason, 'requestedAt', ma.residence_requested_at,
                   'declineReason', ma.residence_decline_reason) END,
                 'changeKind', s.change_kind, 'lostDays', s.lost_days_ack,
                 'lostValues', coalesce(s.lost_value_ack, '[]'),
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
--> statement-breakpoint
-- ===== PayPal ==========================================================================================================

-- Who confirmed the account and when come from here, not from the request. Other details mean another account: it has to be
-- confirmed again.
CREATE FUNCTION app.payment_channel_setting_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF NEW.account_confirmed_at IS DISTINCT FROM OLD.account_confirmed_at AND NEW.account_confirmed_at IS NOT NULL THEN
      NEW.account_confirmed_at := now();
      NEW.account_confirmed_by_user_id := app.user_id();
    ELSIF NEW.instructions IS DISTINCT FROM OLD.instructions THEN
      NEW.account_confirmed_at := NULL;
      NEW.account_confirmed_by_user_id := NULL;
      NEW.account_confirmed_note := NULL;
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER payment_channel_setting_guard BEFORE UPDATE ON payment_channel_setting
  FOR EACH ROW EXECUTE FUNCTION app.payment_channel_setting_guard();
--> statement-breakpoint
-- ===== Who may call these ==============================================================================================

REVOKE ALL ON FUNCTION app.declare_residence(text), app.request_residence_change(text, text),
  app.confirm_residence(text, text, text), app.decline_residence_change(text, text), app.payer_residence(),
  app.start_payment(uuid, text, payment_channel, text, boolean),
  app.start_product_payment(uuid, payment_product, payment_channel, text), app.can_resubmit_payment(uuid),
  app.payment_channel_setting_guard() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.declare_residence(text), app.request_residence_change(text, text),
  app.confirm_residence(text, text, text), app.decline_residence_change(text, text),
  app.start_payment(uuid, text, payment_channel, text, boolean),
  app.start_product_payment(uuid, payment_product, payment_channel, text), app.can_resubmit_payment(uuid) TO fh_app;
--> statement-breakpoint
-- Only app.approve_payment, which checks the residence, may approve.
REVOKE ALL ON FUNCTION app.approve_plan_payment(uuid, text, text), app.approve_product_payment(uuid, text, text) FROM PUBLIC, fh_app;
