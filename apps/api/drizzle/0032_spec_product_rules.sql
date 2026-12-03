-- Paid products and promotion (owner, 2 Dec 2026; spec-4). 0031 adds payment_submission.product, product_price and
-- profile_promotion.
--   D1: a Boost is paid by bank transfer and receipt like a plan, and the owner approves it against the statement. It
--       starts when approved (or when the profile's current Boost ends) and lasts the length quoted. One at a time; the
--       profile must be published and its publisher verified. Featured: the owner picks a profile for 7 days, free.
--   The ownership fee (D2) uses the same payments; its request and approval come with spec-5.

INSERT INTO product_price (product, currency, amount_minor, duration_hours) VALUES
  ('boost', 'LKR', 70000, 24),
  ('ownership', 'LKR', 150000, NULL);
--> statement-breakpoint
ALTER TABLE product_price ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON product_price TO fh_app;
--> statement-breakpoint
CREATE POLICY product_price_select ON product_price FOR SELECT TO fh_app USING (true);
--> statement-breakpoint
ALTER TABLE profile_promotion ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON profile_promotion TO fh_app;
--> statement-breakpoint
-- A profile's own people and staff read its promotions; Discover reads who is lifted through app.profile_tier.
CREATE POLICY profile_promotion_select ON profile_promotion FOR SELECT TO fh_app
  USING (app.operates_profile(profile_id) OR app.is_staff());
--> statement-breakpoint

-- ===== Plans keep to plan payments ===================================================================================

-- As 0009, plus: only another plan payment stops a plan payment (a Boost may be open at the same time).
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
        channel, declared_residence_country, plan_name, plan_level, term_months, daily_request_cap, monthly_request_cap,
        change_kind, lost_days_ack, refund_terms_version)
      VALUES (p_profile, app.user_id(), price.id, p_plan, price.currency, price.amount_minor, app.new_payment_reference(),
        p_channel, p_country, wanted.name, wanted.level, wanted.term_months, wanted.daily_request_cap,
        wanted.monthly_request_cap, change->>'kind', nullif(lost, 0), p_refund_terms)
      RETURNING id INTO new_id;
    UPDATE member_account SET residence_country = p_country WHERE user_id = app.user_id();
    RETURN new_id;
  END
  $$;
--> statement-breakpoint
-- As 0024, plus: only a plan renewal's receipt keeps a plan going while it waits.
CREATE OR REPLACE FUNCTION app.has_active_entitlement(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT coalesce((
      SELECT e.kind IN ('grant', 'replace') AND e.starts_at <= now()
         AND (now() < e.ends_at
              OR (now() < e.ends_at + make_interval(days => app.setting_int('renewal_grace_days', 3))
                  AND EXISTS (SELECT 1 FROM payment_submission s
                              WHERE s.profile_id = target AND s.product = 'plan' AND s.status IN ('pending_review', 'held')
                                AND s.proof_submitted_at <= e.ends_at)))
      FROM entitlement_event e WHERE e.profile_id = target ORDER BY e.seq DESC LIMIT 1), false)
  $$;
--> statement-breakpoint
-- As 0011, plus what each payment buys, and a Boost's dates.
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
                                            'level', coalesce(s.plan_level, pl.level), 'termMonths', coalesce(s.term_months, pl.term_months)),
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
--> statement-breakpoint

-- ===== Promotions ========================================================================================================

-- The promotion running now, if any (a Boost bought while another ran starts when that one ends).
CREATE FUNCTION app.live_promotion(p_profile uuid, p_kind promotion_kind) RETURNS profile_promotion
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT * FROM profile_promotion
    WHERE profile_id = p_profile AND kind = p_kind AND ended_at IS NULL AND starts_at <= now() AND ends_at > now()
    ORDER BY starts_at DESC LIMIT 1
  $$;
--> statement-breakpoint
-- Featured above Boosted above standard. Callers ask only about profiles they may already show (Discover).
CREATE FUNCTION app.profile_tier(p_profile uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT CASE
      WHEN (app.live_promotion(p_profile, 'featured')).id IS NOT NULL THEN 'featured'
      WHEN (app.live_promotion(p_profile, 'boost')).id IS NOT NULL THEN 'boosted'
      ELSE 'standard'
    END
  $$;
--> statement-breakpoint
-- Why a Boost cannot be bought now, or NULL: published, its publisher verified, and no Boost running or waiting.
CREATE FUNCTION app.boost_blocked(p_profile uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT CASE
      WHEN NOT EXISTS (SELECT 1 FROM profile WHERE id = p_profile AND status = 'published') THEN 'not_published'
      WHEN NOT app.publisher_verified(p_profile) THEN 'not_verified'
      WHEN EXISTS (SELECT 1 FROM profile_promotion WHERE profile_id = p_profile AND kind = 'boost' AND ended_at IS NULL
                     AND ends_at > now()) THEN 'already_boosted'
      ELSE NULL
    END
  $$;
--> statement-breakpoint
-- A member starts paying for a Boost (or, from spec-5, the ownership fee): like start_payment, priced from
-- product_price by the currency of residence. Repeating the same choice returns the open payment.
CREATE FUNCTION app.start_product_payment(p_profile uuid, p_product payment_product, p_country text,
                                          p_channel payment_channel, p_refund_terms text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    open_payment payment_submission%ROWTYPE;
    price product_price%ROWTYPE;
    blocked text;
    new_id uuid;
  BEGIN
    IF app.user_id() IS NULL OR NOT app.operates_profile(p_profile) THEN
      RAISE EXCEPTION 'payment_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_product <> 'boost' THEN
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
    blocked := app.boost_blocked(p_profile);
    IF blocked IS NOT NULL THEN
      RAISE EXCEPTION '%', 'boost_' || blocked USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO price FROM product_price
      WHERE product = p_product AND currency = (CASE WHEN p_country = 'LK' THEN 'LKR' ELSE 'USD' END)::currency;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'payment_price_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    IF (price.currency = 'LKR') <> (p_channel = 'lkr_bank_transfer') THEN
      RAISE EXCEPTION 'payment_channel_currency' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM payment_channel_setting WHERE channel = p_channel AND enabled) THEN
      RAISE EXCEPTION 'payment_channel_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO payment_submission (profile_id, payer_user_id, product, currency, amount_minor, reference, channel,
                                    declared_residence_country, duration_hours, refund_terms_version)
      VALUES (p_profile, app.user_id(), p_product, price.currency, price.amount_minor, app.new_payment_reference(),
              p_channel, p_country, price.duration_hours, p_refund_terms)
      RETURNING id INTO new_id;
    UPDATE member_account SET residence_country = p_country WHERE user_id = app.user_id();
    RETURN new_id;
  END
  $$;
--> statement-breakpoint
-- The owner approves a Boost against the statement line, once: it runs from now (or from the end of the Boost
-- running now) for the hours quoted. Approving again with the same line answers as before.
CREATE FUNCTION app.approve_product_payment(p_payment uuid, p_settlement text, p_owner_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    pay payment_submission%ROWTYPE;
    settlement text := app.normalize_settlement(p_settlement);
    promo profile_promotion%ROWTYPE;
    begins timestamptz;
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
    IF pay.product <> 'boost' THEN
      RAISE EXCEPTION 'product_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    IF pay.status = 'approved' THEN
      IF pay.settlement_ref IS DISTINCT FROM settlement THEN
        RAISE EXCEPTION 'payment_already_decided' USING ERRCODE = 'check_violation';
      END IF;
      SELECT * INTO promo FROM profile_promotion WHERE payment_submission_id = p_payment;
      RETURN jsonb_build_object('status', 'already_approved', 'promotionId', promo.id, 'startsAt', promo.starts_at,
                                'endsAt', promo.ends_at);
    END IF;
    IF pay.status NOT IN ('pending_review', 'held') THEN
      RAISE EXCEPTION '%', CASE WHEN pay.status = 'awaiting_proof' THEN 'payment_no_receipt' ELSE 'payment_already_decided' END
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM payment_submission WHERE settlement_ref = settlement AND id <> p_payment) THEN
      RAISE EXCEPTION 'payment_settlement_used' USING ERRCODE = 'unique_violation';
    END IF;
    IF pay.profile_id IS NULL OR NOT EXISTS (SELECT 1 FROM profile WHERE id = pay.profile_id AND status IN ('published', 'paused')) THEN
      RAISE EXCEPTION 'payment_profile_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM app.lock_profiles(pay.profile_id);
    SELECT greatest(now(), coalesce(max(ends_at), now())) INTO begins FROM profile_promotion
      WHERE profile_id = pay.profile_id AND kind = 'boost' AND ended_at IS NULL AND ends_at > now();
    INSERT INTO profile_promotion (profile_id, kind, starts_at, ends_at, payment_submission_id, created_by_user_id)
      VALUES (pay.profile_id, 'boost', begins, begins + make_interval(hours => pay.duration_hours), p_payment, app.user_id())
      RETURNING * INTO promo;
    UPDATE payment_submission
      SET status = 'approved', settlement_ref = settlement, reviewed_by_user_id = app.user_id(), reviewed_at = now(),
          owner_note = coalesce(nullif(btrim(p_owner_note), ''), owner_note), updated_at = now()
      WHERE id = p_payment;
    PERFORM app.notify(pay.payer_user_id, 'payment.approved:' || p_payment, 'payment_approved',
      jsonb_build_object('reference', pay.reference, 'planName', 'Boost',
                         'profileName', (SELECT display_name FROM profile WHERE id = pay.profile_id), 'endsAt', promo.ends_at));
    RETURN jsonb_build_object('status', 'approved', 'promotionId', promo.id, 'startsAt', promo.starts_at, 'endsAt', promo.ends_at);
  END
  $$;
--> statement-breakpoint
-- One way in for the owner's approve button: plans as before (0009), other products above.
ALTER FUNCTION app.approve_payment(uuid, text, text) RENAME TO approve_plan_payment;
--> statement-breakpoint
CREATE FUNCTION app.approve_payment(p_payment uuid, p_settlement text, p_owner_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    IF (SELECT product FROM payment_submission WHERE id = p_payment) IS DISTINCT FROM 'plan'
       AND EXISTS (SELECT 1 FROM payment_submission WHERE id = p_payment) THEN
      RETURN app.approve_product_payment(p_payment, p_settlement, p_owner_note);
    END IF;
    RETURN app.approve_plan_payment(p_payment, p_settlement, p_owner_note);
  END
  $$;
--> statement-breakpoint
-- A refunded Boost stops at once.
CREATE FUNCTION app.end_refunded_promotion() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    IF NEW.status = 'refunded' AND OLD.status <> 'refunded' AND NEW.product = 'boost' THEN
      UPDATE profile_promotion SET ended_at = now() WHERE payment_submission_id = NEW.id AND ended_at IS NULL;
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER payment_submission_refund_promotion AFTER UPDATE OF status ON payment_submission
  FOR EACH ROW EXECUTE FUNCTION app.end_refunded_promotion();
--> statement-breakpoint
-- The owner features a published profile for p_days (7 by default), free; one Featured period at a time.
CREATE FUNCTION app.feature_profile(p_profile uuid, p_days integer DEFAULT 7) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    created uuid;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 30 THEN
      RAISE EXCEPTION 'feature_days_invalid' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM profile WHERE id = p_profile AND status = 'published' AND moderation_hidden_at IS NULL) THEN
      RAISE EXCEPTION 'feature_profile_not_published' USING ERRCODE = 'check_violation';
    END IF;
    IF (app.live_promotion(p_profile, 'featured')).id IS NOT NULL THEN
      RAISE EXCEPTION 'feature_already_featured' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO profile_promotion (profile_id, kind, starts_at, ends_at, created_by_user_id)
      VALUES (p_profile, 'featured', now(), now() + make_interval(days => p_days), app.user_id())
      RETURNING id INTO created;
    RETURN created;
  END
  $$;
--> statement-breakpoint
-- The owner ends a Featured period or a Boost early (a Boost's payment is refunded separately when that is due).
CREATE FUNCTION app.end_promotion(p_promotion uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    UPDATE profile_promotion SET ended_at = now() WHERE id = p_promotion AND ended_at IS NULL AND ends_at > now();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'promotion_not_live' USING ERRCODE = 'no_data_found';
    END IF;
  END
  $$;
--> statement-breakpoint
-- The owner sets a product's price (and a Boost's length) per currency; NULL amount removes that currency.
CREATE FUNCTION app.set_product_price(p_product payment_product, p_currency currency, p_amount integer, p_hours integer)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_amount IS NULL THEN
      DELETE FROM product_price WHERE product = p_product AND currency = p_currency;
      RETURN;
    END IF;
    INSERT INTO product_price (product, currency, amount_minor, duration_hours, updated_by_user_id, updated_at)
      VALUES (p_product, p_currency, p_amount, CASE WHEN p_product = 'boost' THEN p_hours END, app.user_id(), now())
      ON CONFLICT (product, currency) DO UPDATE
        SET amount_minor = EXCLUDED.amount_minor, duration_hours = EXCLUDED.duration_hours,
            updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = now();
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.live_promotion(uuid, promotion_kind), app.profile_tier(uuid), app.boost_blocked(uuid),
  app.start_product_payment(uuid, payment_product, text, payment_channel, text),
  app.approve_product_payment(uuid, text, text), app.approve_payment(uuid, text, text), app.end_refunded_promotion(),
  app.feature_profile(uuid, integer), app.end_promotion(uuid), app.set_product_price(payment_product, currency, integer, integer)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.profile_tier(uuid), app.boost_blocked(uuid),
  app.start_product_payment(uuid, payment_product, text, payment_channel, text), app.approve_payment(uuid, text, text),
  app.feature_profile(uuid, integer), app.end_promotion(uuid), app.set_product_price(payment_product, currency, integer, integer)
  TO fh_app;
