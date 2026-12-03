-- Ownership requests (owner, 2 Dec 2026; spec-5). 0033 adds ownership_request.
--   D2: removing the manager takes effect at once: the manager loses access (requests, connections, contact details),
--       their own contact details leave the profile, and a published profile pauses. Withdrawing consent hides the
--       profile at once, withdraws its pending sent requests, and ends its connections after the owner-set grace
--       (consent_withdrawal_grace_days, default 7; job consent.connections_end). Either way the candidate gets the
--       profile back by an ownership request and the ownership fee, which the owner approves against the statement;
--       the profile then becomes self-managed and keeps its plan time (app.move_to_candidate, 0011).

INSERT INTO platform_setting (key, value) VALUES ('consent_withdrawal_grace_days', 7) ON CONFLICT (key) DO NOTHING;
--> statement-breakpoint
ALTER TABLE ownership_request ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON ownership_request TO fh_app;
--> statement-breakpoint
-- The candidate and staff read requests; the database functions below write them.
CREATE POLICY ownership_request_select ON ownership_request FOR SELECT TO fh_app
  USING (candidate_user_id = app.user_id() OR app.is_staff());
--> statement-breakpoint

-- The candidate removes the manager (replacing the free, instant takeover of 0011): the manager is out now, the profile
-- pauses, and a request for ownership opens, to be paid for.
CREATE OR REPLACE FUNCTION app.candidate_take_over(target uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    prof profile%ROWTYPE;
    manager text;
    request uuid;
  BEGIN
    SELECT * INTO prof FROM profile WHERE id = target FOR UPDATE;
    IF NOT FOUND OR app.user_id() IS NULL OR prof.candidate_user_id IS DISTINCT FROM app.user_id() THEN
      RETURN jsonb_build_object('status', 'forbidden');
    END IF;
    IF prof.management = 'self' THEN
      RETURN jsonb_build_object('status', 'already_self_managed');
    END IF;
    PERFORM app.lock_profiles(target);
    UPDATE profile_manager SET revoked_at = now(), revoked_reason = 'candidate_removed'
      WHERE profile_id = target AND revoked_at IS NULL
      RETURNING manager_user_id INTO manager;
    DELETE FROM private_contact WHERE profile_id = target AND person = 'manager';
    UPDATE payment_submission SET status = 'cancelled', updated_at = now()
      WHERE profile_id = target AND status = 'awaiting_proof' AND payer_user_id IS DISTINCT FROM prof.candidate_user_id;
    UPDATE profile SET status = 'paused' WHERE id = target AND status = 'published';
    SELECT id INTO request FROM ownership_request WHERE profile_id = target AND status = 'open';
    IF request IS NULL THEN
      INSERT INTO ownership_request (profile_id, candidate_user_id, reason)
        VALUES (target, prof.candidate_user_id, 'manager_removed') RETURNING id INTO request;
    END IF;
    IF manager IS NOT NULL THEN
      PERFORM app.notify(manager, 'profile.manager_removed:' || target, 'manager_removed',
        jsonb_build_object('profileName', prof.display_name));
    END IF;
    RETURN jsonb_build_object('status', 'manager_removed', 'ownershipRequestId', request,
                              'profileStatus', (SELECT status FROM profile WHERE id = target));
  END
  $$;
--> statement-breakpoint
-- Withdrawing consent (0005), plus: the profile's pending sent requests are withdrawn at once. Its connections end
-- after the grace (app.end_withdrawn_connections).
CREATE OR REPLACE FUNCTION app.candidate_withdraw_consent(target uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    UPDATE profile
      SET candidate_objection_at = coalesce(candidate_objection_at, now()),
          status = CASE WHEN status = 'published' THEN 'paused'::profile_status ELSE status END
      WHERE id = target AND management = 'manager' AND candidate_user_id = app.user_id();
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'forbidden');
    END IF;
    UPDATE interest SET status = 'withdrawn', responded_at = now()
      WHERE sender_profile_id = target AND status = 'pending';
    RETURN jsonb_build_object('status', 'withdrawn');
  END
  $$;
--> statement-breakpoint
-- Consent is no longer restored for free (owner, 2 Dec 2026): the candidate asks for ownership instead.
CREATE OR REPLACE FUNCTION app.candidate_restore_consent(target uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    IF NOT app.is_candidate_of(target) THEN
      RETURN jsonb_build_object('status', 'forbidden');
    END IF;
    RETURN jsonb_build_object('status', 'ownership_request_needed');
  END
  $$;
--> statement-breakpoint
-- The candidate asks for ownership: after withdrawing consent, or again after removing the manager if an earlier request
-- was cancelled. Returns the open request (an existing one is returned as it is).
CREATE FUNCTION app.request_ownership(target uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    prof profile%ROWTYPE;
    request uuid;
  BEGIN
    SELECT * INTO prof FROM profile WHERE id = target FOR UPDATE;
    IF NOT FOUND OR app.user_id() IS NULL OR prof.candidate_user_id IS DISTINCT FROM app.user_id() OR prof.status = 'deleted' THEN
      RAISE EXCEPTION 'profile_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT id INTO request FROM ownership_request WHERE profile_id = target AND status = 'open';
    IF request IS NOT NULL THEN
      RETURN request;
    END IF;
    IF prof.management = 'self' THEN
      RAISE EXCEPTION 'ownership_not_needed' USING ERRCODE = 'check_violation';
    END IF;
    IF prof.candidate_objection_at IS NULL
       AND EXISTS (SELECT 1 FROM profile_manager WHERE profile_id = target AND revoked_at IS NULL) THEN
      RAISE EXCEPTION 'ownership_not_needed' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO ownership_request (profile_id, candidate_user_id, reason)
      VALUES (target, prof.candidate_user_id,
              CASE WHEN prof.candidate_objection_at IS NOT NULL THEN 'consent_withdrawn' ELSE 'manager_removed' END::ownership_reason)
      RETURNING id INTO request;
    RETURN request;
  END
  $$;
--> statement-breakpoint
-- Approving the ownership fee (called by app.approve_product_payment with the payment locked and checked): the
-- profile moves to the candidate (any manager left is revoked), the objection is lifted, the request is approved, and
-- the candidate is told. The profile stays paused until the candidate publishes it.
CREATE FUNCTION app.complete_ownership(p_payment uuid, p_settlement text, p_owner_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    pay payment_submission%ROWTYPE;
    request ownership_request%ROWTYPE;
  BEGIN
    SELECT * INTO pay FROM payment_submission WHERE id = p_payment;
    SELECT * INTO request FROM ownership_request
      WHERE profile_id = pay.profile_id AND status = 'open' AND payment_submission_id = p_payment FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ownership_request_needed' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM app.move_to_candidate(pay.profile_id, 'candidate_removed');
    UPDATE profile SET candidate_objection_at = NULL WHERE id = pay.profile_id;
    UPDATE ownership_request SET status = 'approved', decided_at = now() WHERE id = request.id;
    UPDATE payment_submission
      SET status = 'approved', settlement_ref = p_settlement, reviewed_by_user_id = app.user_id(), reviewed_at = now(),
          owner_note = coalesce(nullif(btrim(p_owner_note), ''), owner_note), updated_at = now()
      WHERE id = p_payment;
    PERFORM app.notify(pay.payer_user_id, 'payment.approved:' || p_payment, 'ownership_approved',
      jsonb_build_object('reference', pay.reference, 'profileName', (SELECT display_name FROM profile WHERE id = pay.profile_id)));
    RETURN jsonb_build_object('status', 'approved', 'ownershipRequestId', request.id, 'startsAt', now(), 'endsAt', now());
  END
  $$;
--> statement-breakpoint
-- As 0032, plus the ownership fee, for the candidate's own open request.
CREATE OR REPLACE FUNCTION app.start_product_payment(p_profile uuid, p_product payment_product, p_country text,
                                          p_channel payment_channel, p_refund_terms text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    open_payment payment_submission%ROWTYPE;
    request ownership_request%ROWTYPE;
    price product_price%ROWTYPE;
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
    IF p_product = 'ownership' THEN
      UPDATE ownership_request SET payment_submission_id = new_id WHERE id = request.id;
    END IF;
    UPDATE member_account SET residence_country = p_country WHERE user_id = app.user_id();
    RETURN new_id;
  END
  $$;
--> statement-breakpoint
-- As 0032, plus the ownership fee (app.complete_ownership); a Boost's email is its own.
CREATE OR REPLACE FUNCTION app.approve_product_payment(p_payment uuid, p_settlement text, p_owner_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    pay payment_submission%ROWTYPE;
    settlement text := app.normalize_settlement(p_settlement);
    promo profile_promotion%ROWTYPE;
    begins timestamptz;
    request ownership_request%ROWTYPE;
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
    IF pay.product NOT IN ('boost', 'ownership') THEN
      RAISE EXCEPTION 'product_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    IF pay.status = 'approved' THEN
      IF pay.settlement_ref IS DISTINCT FROM settlement THEN
        RAISE EXCEPTION 'payment_already_decided' USING ERRCODE = 'check_violation';
      END IF;
      IF pay.product = 'ownership' THEN
        SELECT * INTO request FROM ownership_request WHERE payment_submission_id = p_payment;
        RETURN jsonb_build_object('status', 'already_approved', 'ownershipRequestId', request.id, 'startsAt', request.decided_at,
                                  'endsAt', request.decided_at);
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
    IF pay.profile_id IS NULL OR NOT EXISTS (
         SELECT 1 FROM profile WHERE id = pay.profile_id
           AND (status IN ('published', 'paused') OR (pay.product = 'ownership' AND status <> 'deleted'))) THEN
      RAISE EXCEPTION 'payment_profile_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM app.lock_profiles(pay.profile_id);
    IF pay.product = 'ownership' THEN
      RETURN app.complete_ownership(p_payment, settlement, p_owner_note);
    END IF;
    SELECT greatest(now(), coalesce(max(ends_at), now())) INTO begins FROM profile_promotion
      WHERE profile_id = pay.profile_id AND kind = 'boost' AND ended_at IS NULL AND ends_at > now();
    INSERT INTO profile_promotion (profile_id, kind, starts_at, ends_at, payment_submission_id, created_by_user_id)
      VALUES (pay.profile_id, 'boost', begins, begins + make_interval(hours => pay.duration_hours), p_payment, app.user_id())
      RETURNING * INTO promo;
    UPDATE payment_submission
      SET status = 'approved', settlement_ref = settlement, reviewed_by_user_id = app.user_id(), reviewed_at = now(),
          owner_note = coalesce(nullif(btrim(p_owner_note), ''), owner_note), updated_at = now()
      WHERE id = p_payment;
    PERFORM app.notify(pay.payer_user_id, 'payment.approved:' || p_payment, 'boost_approved',
      jsonb_build_object('reference', pay.reference, 'planName', 'Boost',
                         'profileName', (SELECT display_name FROM profile WHERE id = pay.profile_id), 'endsAt', promo.ends_at));
    RETURN jsonb_build_object('status', 'approved', 'promotionId', promo.id, 'startsAt', promo.starts_at, 'endsAt', promo.ends_at);
  END
  $$;
--> statement-breakpoint
-- Connections of profiles whose candidate withdrew consent more than the grace ago end now ("candidate_takedown"),
-- logged like any end. Run by the job consent.connections_end as the system.
CREATE FUNCTION app.end_withdrawn_connections() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    c record;
    ended integer := 0;
  BEGIN
    FOR c IN
      SELECT cn.id FROM connection cn
      JOIN profile p ON p.id IN (cn.profile_low, cn.profile_high)
      WHERE cn.ended_at IS NULL AND p.candidate_objection_at IS NOT NULL
        AND p.candidate_objection_at <= now() - make_interval(days => app.setting_int('consent_withdrawal_grace_days', 7))
    LOOP
      UPDATE connection SET ended_at = now(), end_reason = 'candidate_takedown' WHERE id = c.id AND ended_at IS NULL;
      IF FOUND THEN
        PERFORM app.log_disclosure(c.id, 'revoked');
        ended := ended + 1;
      END IF;
    END LOOP;
    RETURN ended;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.request_ownership(uuid), app.complete_ownership(uuid, text, text),
  app.end_withdrawn_connections() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.request_ownership(uuid) TO fh_app;
--> statement-breakpoint
-- As 0030, plus: once the candidate removed the manager, the manager's badge no longer applies.
CREATE OR REPLACE FUNCTION app.profile_badges(target uuid)
  RETURNS TABLE (manager_verified boolean, candidate_consent_verified boolean, candidate_verified boolean,
                 candidate_identity_verified boolean, states jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    WITH p AS (
      SELECT p.*,
             (SELECT pm.manager_user_id FROM profile_manager pm WHERE pm.profile_id = p.id AND pm.revoked_at IS NULL) AS mgr
      FROM profile p
      WHERE p.id = target
        AND (app.operates_profile(p.id) OR app.is_staff() OR app.can_browse(p.id) OR app.connected_to(p.id))
    ),
    s AS (
      SELECT p.id,
        CASE WHEN p.management = 'self' OR p.mgr IS NULL THEN 'not_applicable' ELSE app.identity_check_state(p.mgr, false) END AS manager,
        CASE
          WHEN p.candidate_user_id IS NOT NULL
           AND (p.management = 'self' OR (p.candidate_confirmed_at IS NOT NULL AND p.candidate_objection_at IS NULL))
           AND EXISTS (SELECT 1 FROM auth_user u WHERE u.id = p.candidate_user_id AND u.phone_number_verified IS TRUE)
            THEN 'earned'
          WHEN p.management = 'manager' AND p.candidate_user_id IS NULL AND p.candidate_objection_at IS NULL
           AND EXISTS (SELECT 1 FROM invitation i WHERE i.profile_id = p.id AND i.consumed_at IS NULL
                         AND i.superseded_at IS NULL AND i.expires_at > now())
            THEN 'pending'
          ELSE 'not_submitted'
        END AS consent,
        app.identity_check_state(p.candidate_user_id, true) AS candidate
      FROM p
    )
    SELECT s.manager = 'earned', s.consent = 'earned', s.candidate = 'earned', s.candidate = 'earned',
           CASE WHEN app.operates_profile(s.id) THEN jsonb_build_object(
             'managerVerified', s.manager, 'candidateConsentVerified', s.consent,
             'candidateVerified', s.candidate, 'candidateIdentityVerified', s.candidate) END
    FROM s
  $$;
