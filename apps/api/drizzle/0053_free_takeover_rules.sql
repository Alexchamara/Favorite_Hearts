-- Taking a profile over is free in every country (owner, 25 Dec 2026; pricing v1.1, pr-6). It replaces the ownership fee of
-- 2 Dec 2026 (0034). The first half stays: removing the manager, or withdrawing consent, still takes effect at once and opens
-- (or lets the candidate open) an ownership request. What completes the request is no longer a payment but the candidate's
-- own checks: phone, selfie and identity document, all approved (app.identity_check_state, 0030). The profile's plan time, a
-- renewal that waits and unused included Boosts belong to the profile, so they stay on it.

-- ===== The profile passes to its candidate ============================================================================

-- As 0011 (also the manager's hand-over and account deletion), plus: the candidate who now runs the profile alone has no
-- objection left to lift and no request left to wait for. Without this, a hand-over after withdrawn consent left a profile
-- that nobody could publish or ask for.
CREATE OR REPLACE FUNCTION app.move_to_candidate(target uuid, reason manager_revoke_reason) RETURNS profile_status
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    candidate text;
    result profile_status;
  BEGIN
    SELECT candidate_user_id INTO candidate FROM profile WHERE id = target FOR UPDATE;
    UPDATE profile_manager SET revoked_at = now(), revoked_reason = reason
      WHERE profile_id = target AND revoked_at IS NULL;
    DELETE FROM private_contact WHERE profile_id = target AND person = 'manager';
    UPDATE payment_submission SET status = 'cancelled', updated_at = now()
      WHERE profile_id = target AND status = 'awaiting_proof' AND payer_user_id IS DISTINCT FROM candidate;
    UPDATE profile
      SET management = 'self', candidate_objection_at = NULL,
          status = CASE WHEN status = 'published' AND NOT app.publisher_verified(target)
                        THEN 'paused'::profile_status ELSE status END
      WHERE id = target
      RETURNING status INTO result;
    UPDATE ownership_request SET status = 'approved', decided_at = now() WHERE profile_id = target AND status = 'open';
    RETURN result;
  END
  $$;
--> statement-breakpoint
-- Completes the open request of a profile, if its candidate's checks are all approved. The profile stays hidden until they
-- publish it: a draft whose setup the manager had finished goes back to its last step, so that it is not published by itself.
-- Called with the candidate's lock held (app.lock_takeover).
CREATE FUNCTION app.finish_takeover(p_profile uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    prof profile%ROWTYPE;
    request ownership_request%ROWTYPE;
    manager text;
  BEGIN
    SELECT * INTO prof FROM profile WHERE id = p_profile FOR UPDATE;
    IF NOT FOUND OR prof.status = 'deleted' OR app.identity_check_state(prof.candidate_user_id, true) <> 'earned' THEN
      RETURN false;
    END IF;
    SELECT * INTO request FROM ownership_request
      WHERE profile_id = p_profile AND status = 'open' AND candidate_user_id = prof.candidate_user_id FOR UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    PERFORM app.lock_profiles(p_profile);
    SELECT manager_user_id INTO manager FROM profile_manager WHERE profile_id = p_profile AND revoked_at IS NULL;
    PERFORM app.move_to_candidate(p_profile, 'candidate_removed');
    UPDATE profile SET setup_completed_at = NULL WHERE id = p_profile AND status = 'draft';
    IF manager IS NOT NULL THEN
      PERFORM app.notify(manager, 'profile.manager_removed:' || p_profile, 'manager_removed',
        jsonb_build_object('profileName', prof.display_name));
    END IF;
    PERFORM app.notify(prof.candidate_user_id, 'ownership.approved:' || request.id, 'ownership_approved',
      jsonb_build_object('profileName', prof.display_name));
    RETURN true;
  END
  $$;
--> statement-breakpoint
-- One at a time per candidate: a document approved in the same moment as the manager is removed would otherwise see no
-- request yet, while the request sees no approval yet, and nothing would complete it.
CREATE FUNCTION app.lock_takeover(p_user text) RETURNS void
  LANGUAGE sql
  AS $$ SELECT pg_advisory_xact_lock(hashtextextended('takeover:' || p_user, 0)) $$;
--> statement-breakpoint
-- Every open request of a candidate, once a check of theirs is approved.
CREATE FUNCTION app.finish_takeovers_of(p_user text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    request record;
  BEGIN
    PERFORM app.lock_takeover(p_user);
    FOR request IN SELECT profile_id FROM ownership_request WHERE candidate_user_id = p_user AND status = 'open' LOOP
      PERFORM app.finish_takeover(request.profile_id);
    END LOOP;
  END
  $$;
--> statement-breakpoint
-- Named to fire before 0026's publish triggers on the same tables: the profile passes to its candidate first.
CREATE FUNCTION app.finish_takeover_for_document() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    PERFORM app.finish_takeovers_of(NEW.subject_user_id);
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER verification_case_finish_takeover AFTER UPDATE OF status ON verification_case
  FOR EACH ROW WHEN (NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved' AND NEW.subject_user_id IS NOT NULL)
  EXECUTE FUNCTION app.finish_takeover_for_document();
--> statement-breakpoint
CREATE FUNCTION app.finish_takeover_for_phone() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    PERFORM app.finish_takeovers_of(NEW.id);
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER auth_user_phone_finish_takeover AFTER UPDATE OF phone_number_verified ON auth_user
  FOR EACH ROW WHEN (NEW.phone_number_verified IS TRUE AND OLD.phone_number_verified IS NOT TRUE)
  EXECUTE FUNCTION app.finish_takeover_for_phone();
--> statement-breakpoint
-- As 0034, and at once complete for a candidate whose checks are already approved.
CREATE OR REPLACE FUNCTION app.candidate_take_over(target uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    prof profile%ROWTYPE;
    manager text;
    request uuid;
  BEGIN
    PERFORM app.lock_takeover(coalesce(app.user_id(), ''));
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
    PERFORM app.finish_takeover(target);
    RETURN jsonb_build_object('status', 'manager_removed', 'ownershipRequestId', request,
                              'profileStatus', (SELECT status FROM profile WHERE id = target));
  END
  $$;
--> statement-breakpoint
-- As 0034, and at once complete for a candidate whose checks are already approved.
CREATE OR REPLACE FUNCTION app.request_ownership(target uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    prof profile%ROWTYPE;
    request uuid;
  BEGIN
    PERFORM app.lock_takeover(coalesce(app.user_id(), ''));
    SELECT * INTO prof FROM profile WHERE id = target FOR UPDATE;
    IF NOT FOUND OR app.user_id() IS NULL OR prof.candidate_user_id IS DISTINCT FROM app.user_id() OR prof.status = 'deleted' THEN
      RAISE EXCEPTION 'profile_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT id INTO request FROM ownership_request WHERE profile_id = target AND status = 'open';
    IF request IS NOT NULL THEN
      PERFORM app.finish_takeover(target);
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
    PERFORM app.finish_takeover(target);
    RETURN request;
  END
  $$;
--> statement-breakpoint
-- As 0026, but never a profile that is being taken over: its candidate publishes it.
CREATE OR REPLACE FUNCTION app.publish_finished_profiles(p_user text) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    published record;
    n integer := 0;
  BEGIN
    IF p_user IS NULL THEN RETURN 0; END IF;
    FOR published IN
      UPDATE profile p SET status = 'published'
       WHERE p.status = 'draft' AND p.setup_completed_at IS NOT NULL
         AND p.candidate_objection_at IS NULL AND p.moderation_hidden_at IS NULL
         AND p.display_name IS NOT NULL AND p.gender IS NOT NULL AND p.birth_date IS NOT NULL
         AND p.country_code IS NOT NULL AND p.occupation IS NOT NULL AND p.education IS NOT NULL
         AND p.height_cm IS NOT NULL AND p.marital_status IS NOT NULL AND p.bio IS NOT NULL
         AND p.adult_declared_at IS NOT NULL
         AND EXISTS (SELECT 1 FROM private_contact c WHERE c.profile_id = p.id AND c.kind = 'phone')
         AND coalesce((SELECT m.manager_user_id FROM profile_manager m WHERE m.profile_id = p.id AND m.revoked_at IS NULL),
                      p.candidate_user_id) = p_user
         AND app.publisher_verified(p.id)
         AND NOT EXISTS (SELECT 1 FROM ownership_request r WHERE r.profile_id = p.id AND r.status = 'open')
      RETURNING p.id, p.display_name
    LOOP
      PERFORM app.notify(p_user, 'profile_published:' || published.id, 'profile_published',
                         jsonb_build_object('profileName', published.display_name));
      n := n + 1;
    END LOOP;
    RETURN n;
  END
  $$;
--> statement-breakpoint
-- ===== The fee is gone ==================================================================================================

-- As 0051, for a Boost only.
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
--> statement-breakpoint
-- As 0051, but an ownership fee is refunded, never approved. One approved before this still answers a repeated click.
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
    IF pay.product = 'ownership' THEN
      RAISE EXCEPTION 'payment_fee_removed' USING ERRCODE = 'check_violation';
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
           AND status IN ('published', 'paused')) THEN
      RAISE EXCEPTION 'payment_profile_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM app.lock_profiles(pay.profile_id);
    SELECT greatest(now(), coalesce(max(ends_at), now())) INTO begins FROM profile_promotion
      WHERE profile_id = pay.profile_id AND kind = 'boost' AND ended_at IS NULL AND ends_at > now();
    INSERT INTO profile_promotion (profile_id, kind, source, starts_at, ends_at, payment_submission_id, created_by_user_id)
      VALUES (pay.profile_id, 'boost', 'paid', begins, begins + make_interval(hours => pay.duration_hours), p_payment, app.user_id())
      RETURNING * INTO promo;
    UPDATE payment_submission
      SET status = 'approved', settlement_ref = settlement, reviewed_by_user_id = app.user_id(), reviewed_at = now(),
          owner_note = coalesce(nullif(btrim(p_owner_note), ''), owner_note), updated_at = now()
      WHERE id = p_payment;
    PERFORM app.notify(pay.payer_user_id, 'payment.approved:' || p_payment, 'boost_approved',
      jsonb_build_object('reference', pay.reference, 'planName', 'Boost',
                         'profileName', (SELECT display_name FROM profile WHERE id = pay.profile_id), 'startsAt', promo.starts_at,
                         'endsAt', promo.ends_at, 'waiting', promo.starts_at > now()));
    RETURN jsonb_build_object('status', 'approved', 'promotionId', promo.id, 'startsAt', promo.starts_at, 'endsAt', promo.ends_at);
  END
  $$;
--> statement-breakpoint
DROP FUNCTION app.complete_ownership(uuid, text, text);
--> statement-breakpoint
-- As 0047: a rejected ownership fee is not sent again.
CREATE OR REPLACE FUNCTION app.can_resubmit_payment(p_payment uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    pay payment_submission%ROWTYPE;
    home text;
    change jsonb;
  BEGIN
    SELECT * INTO pay FROM payment_submission WHERE id = p_payment;
    IF NOT FOUND OR pay.status <> 'rejected' OR pay.profile_id IS NULL OR pay.product = 'ownership'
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
-- As 0047: an ownership fee takes no more receipts.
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
    IF pay.product = 'ownership' THEN
      RAISE EXCEPTION 'payment_closed' USING ERRCODE = 'check_violation';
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
  END
  $$;
--> statement-breakpoint
-- As 0047; the email names what the payment was for.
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
      jsonb_build_object('reference', pay.reference, 'planName', pay.plan_name, 'product', pay.product, 'reason', btrim(p_reason),
                         'canResubmit', app.can_resubmit_payment(p_payment)));
  END
  $$;
--> statement-breakpoint
-- As 0051; the email names what the payment was for, and only an ownership fee can be refunded because it was removed.
CREATE OR REPLACE FUNCTION app.refund_payment(p_payment uuid, p_reason refund_reason, p_end_plan boolean, p_settlement text,
                                   p_message text, p_owner_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    pay payment_submission%ROWTYPE;
    settlement text;
    ended boolean := false;
    removed boolean := false;
    term entitlement_event%ROWTYPE;
    next_term entitlement_event%ROWTYPE;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_reason IS NULL THEN
      RAISE EXCEPTION 'payment_refund_reason_required' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO pay FROM payment_submission WHERE id = p_payment FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'payment_not_found' USING ERRCODE = 'no_data_found';
    END IF;
    IF p_reason::text = 'fee_removed' AND pay.product <> 'ownership' THEN
      RAISE EXCEPTION 'payment_refund_reason_required' USING ERRCODE = 'check_violation';
    END IF;
    IF pay.status = 'approved' THEN
      settlement := pay.settlement_ref;
    ELSIF pay.status IN ('pending_review', 'held') THEN
      settlement := app.normalize_settlement(p_settlement);
      IF settlement IS NULL OR char_length(settlement) < 3 THEN
        RAISE EXCEPTION 'payment_settlement_required' USING ERRCODE = 'check_violation';
      END IF;
      IF EXISTS (SELECT 1 FROM payment_submission WHERE settlement_ref = settlement AND id <> p_payment) THEN
        RAISE EXCEPTION 'payment_settlement_used' USING ERRCODE = 'unique_violation';
      END IF;
    ELSE
      RAISE EXCEPTION 'payment_not_refundable' USING ERRCODE = 'check_violation';
    END IF;
    IF pay.status = 'approved' AND p_end_plan AND pay.profile_id IS NOT NULL THEN
      PERFORM app.lock_profiles(pay.profile_id);
      SELECT * INTO term FROM app.plan_terms(pay.profile_id) t WHERE t.payment_submission_id = p_payment AND now() < t.ends_at;
      IF FOUND THEN
        IF term.starts_at > now() THEN
          removed := true;
        ELSE
          ended := true;
          SELECT * INTO next_term FROM app.plan_terms(pay.profile_id) t WHERE t.starts_at > now() ORDER BY t.starts_at LIMIT 1;
        END IF;
        INSERT INTO entitlement_event (profile_id, kind, plan_id, payment_submission_id, actor_user_id, reason)
          VALUES (pay.profile_id, 'refund', pay.plan_id, p_payment, app.user_id(), p_reason::text);
        IF next_term.id IS NOT NULL THEN
          INSERT INTO entitlement_event (profile_id, kind, plan_id, payment_submission_id, starts_at, ends_at, daily_request_cap,
                                         monthly_request_cap, shortlist_limit, included_boosts, moved, moved_from_id,
                                         actor_user_id, reason)
            VALUES (pay.profile_id, 'replace', next_term.plan_id, next_term.payment_submission_id, now(),
                    now() + (next_term.ends_at - next_term.starts_at), next_term.daily_request_cap, next_term.monthly_request_cap,
                    next_term.shortlist_limit, next_term.included_boosts, true,
                    coalesce(next_term.moved_from_id, next_term.id), app.user_id(), 'renewal_brought_forward')
            RETURNING * INTO next_term;
        END IF;
      END IF;
    END IF;
    UPDATE payment_submission
      SET status = 'refunded', refund_reason = p_reason, settlement_ref = settlement,
          decision_note = coalesce(nullif(btrim(p_message), ''), decision_note),
          reviewed_by_user_id = app.user_id(), reviewed_at = now(),
          owner_note = coalesce(nullif(btrim(p_owner_note), ''), owner_note), updated_at = now()
      WHERE id = p_payment;
    PERFORM app.notify(pay.payer_user_id, 'payment.refunded:' || p_payment, 'payment_refunded',
      jsonb_build_object('reference', pay.reference, 'planName', pay.plan_name, 'product', pay.product, 'reason', p_reason, 'planEnded', ended,
                         'renewalRemoved', removed, 'renewalEndsAt', next_term.ends_at));
    RETURN jsonb_build_object('planEnded', ended, 'renewalRemoved', removed, 'renewalEndsAt', next_term.ends_at);
  END
  $$;
--> statement-breakpoint
-- As 0042: only a Boost has a price of its own.
CREATE OR REPLACE FUNCTION app.set_product_price(p_product payment_product, p_currency currency, p_amount integer, p_hours integer)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    cur product_price_version%ROWTYPE;
    hours integer := p_hours;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_product <> 'boost' THEN
      RAISE EXCEPTION 'product_unavailable' USING ERRCODE = 'check_violation';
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
REVOKE ALL ON FUNCTION app.finish_takeover(uuid), app.lock_takeover(text), app.finish_takeovers_of(text),
  app.finish_takeover_for_document(), app.finish_takeover_for_phone() FROM PUBLIC;
--> statement-breakpoint
-- ===== What was open ====================================================================================================

-- The prices close and stay as history. Fees without a receipt stop here; fees with one wait in the owner's payment queue to
-- be refunded. Decided ones are not touched.
UPDATE product_price_version SET effective_to = clock_timestamp() WHERE product = 'ownership' AND effective_to IS NULL;
--> statement-breakpoint
UPDATE payment_submission SET status = 'cancelled', updated_at = now() WHERE product = 'ownership' AND status = 'awaiting_proof';
--> statement-breakpoint
-- Open requests go on for free: complete now for the candidates whose checks are already approved.
SELECT app.finish_takeover(profile_id) FROM ownership_request WHERE status = 'open';
