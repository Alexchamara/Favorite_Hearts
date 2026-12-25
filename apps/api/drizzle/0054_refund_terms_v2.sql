-- New refund terms (pricing v1.1, pr-7, 25 Dec 2026): a renewal starts when the current term ends, an upgrade also loses a
-- renewal that waits, and Boosts are covered. A payment stores the version its payer confirmed: new ones store refund-v2,
-- those started before keep refund-v1. The API sends the version (REFUND_TERMS_VERSION in packages/shared).

-- As 0047, with the new version.
CREATE OR REPLACE FUNCTION app.start_payment(p_profile uuid, p_plan text, p_channel payment_channel,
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
    IF p_refund_terms IS DISTINCT FROM 'refund-v2' THEN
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
-- As 0053, with the new version.
CREATE OR REPLACE FUNCTION app.start_product_payment(p_profile uuid, p_product payment_product, p_channel payment_channel, p_refund_terms text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    open_payment payment_submission%ROWTYPE;
    price product_price_version%ROWTYPE;
    blocked text;
    home text;
    new_id uuid;
  BEGIN
    IF app.user_id() IS NULL OR NOT app.operates_profile(p_profile) THEN
      RAISE EXCEPTION 'payment_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_product <> 'boost' THEN
      RAISE EXCEPTION 'product_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    IF p_refund_terms IS DISTINCT FROM 'refund-v2' THEN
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
    blocked := app.boost_sale_blocked(p_profile);
    IF blocked IS NOT NULL THEN
      RAISE EXCEPTION '%', 'boost_' || blocked USING ERRCODE = 'check_violation';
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
    RETURN new_id;
  END
  $$;
