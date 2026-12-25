-- Pricing v1.1, phase pr-5 (docs/PRICING-V1.1-PLAN.md; owner, 24 and 25 Dec 2026): Boosts. 0050 adds where a Boost came
-- from, the plan term an included one belongs to, and why one ended early.
--   One Boost runs and one waits, whether paid for or included in the plan. A payment that is open keeps a place, so a
--   Boost that is paid for is never refused at approval. The member starts included Boosts; they go with their plan term.
--   The clock runs while a member hides the profile. Time lost to a moderation that staff undo is given back. An upheld
--   report, or marking the profile engaged or married, ends the profile's Boosts.
--   boost_enabled (the Rules screen) stops new sales only.

INSERT INTO platform_setting (key, value) VALUES ('boost_enabled', 1) ON CONFLICT (key) DO NOTHING;
--> statement-breakpoint
-- ===== What runs and what waits ========================================================================================

-- A profile's Boosts that run or wait, in order.
CREATE FUNCTION app.live_boosts(p_profile uuid) RETURNS SETOF profile_promotion
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT * FROM profile_promotion
    WHERE profile_id = p_profile AND kind = 'boost' AND ended_at IS NULL AND ends_at > now()
    ORDER BY starts_at, created_at
  $$;
--> statement-breakpoint
-- The profiles with a Boost running now (Discover reads them under row-level security, as app.featured_profiles).
CREATE FUNCTION app.boosted_profiles() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT DISTINCT profile_id FROM profile_promotion
    WHERE kind = 'boost' AND ended_at IS NULL AND starts_at <= now() AND ends_at > now()
  $$;
--> statement-breakpoint
-- Why another Boost cannot be added now, or NULL: the profile is published, not hidden by reports and its publisher
-- verified, and fewer than two Boosts run, wait or are being paid for.
CREATE OR REPLACE FUNCTION app.boost_blocked(p_profile uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT CASE
      WHEN NOT EXISTS (SELECT 1 FROM profile WHERE id = p_profile AND status = 'published') THEN 'not_published'
      WHEN EXISTS (SELECT 1 FROM profile WHERE id = p_profile AND moderation_hidden_at IS NOT NULL) THEN 'hidden'
      WHEN NOT app.publisher_verified(p_profile) THEN 'not_verified'
      WHEN (SELECT count(*) FROM app.live_boosts(p_profile))
           + (SELECT count(*) FROM payment_submission
              WHERE profile_id = p_profile AND product = 'boost' AND status IN ('awaiting_proof', 'pending_review', 'held')) >= 2
        THEN 'queue_full'
    END
  $$;
--> statement-breakpoint
-- The same for a new sale, which the owner can switch off. An order already made can still be paid and approved.
CREATE FUNCTION app.boost_sale_blocked(p_profile uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT CASE WHEN app.setting_int('boost_enabled', 1) = 0 THEN 'sales_off' ELSE app.boost_blocked(p_profile) END
  $$;
--> statement-breakpoint
-- ===== Boosts included in a plan ========================================================================================

-- The term in force and its Boosts: how many, how many are left, until when, and why one cannot start now. The 72 hours
-- after a term's end are not part of it. NULL when no term is in force or it includes none.
CREATE FUNCTION app.included_boosts(p_profile uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    term entitlement_event%ROWTYPE;
    unused integer;
    begins timestamptz;
  BEGIN
    IF NOT (app.operates_profile(p_profile) OR app.is_owner()) THEN
      RAISE EXCEPTION 'payment_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO term FROM app.plan_terms(p_profile) t
      WHERE t.starts_at <= now() AND now() < t.ends_at ORDER BY t.starts_at DESC, t.seq DESC LIMIT 1;
    IF NOT FOUND OR term.included_boosts = 0 THEN
      RETURN NULL;
    END IF;
    SELECT greatest(0, term.included_boosts - count(*)) INTO unused FROM profile_promotion
      WHERE entitlement_event_id = coalesce(term.moved_from_id, term.id);
    SELECT coalesce(max(ends_at), now()) INTO begins FROM app.live_boosts(p_profile);
    RETURN jsonb_build_object(
      'termId', coalesce(term.moved_from_id, term.id), 'total', term.included_boosts, 'left', unused,
      'useBy', term.ends_at, 'startsAt', begins,
      'blocked', CASE WHEN unused = 0 THEN 'none_left'
                      ELSE coalesce(app.boost_blocked(p_profile), CASE WHEN begins >= term.ends_at THEN 'after_plan' END) END);
  END
  $$;
--> statement-breakpoint
-- The member starts one, for 168 hours: now, or when the Boost that runs ends, if that is before the plan ends. p_left is
-- how many the member saw left, so a second click cannot use a second Boost.
CREATE FUNCTION app.start_included_boost(p_profile uuid, p_left integer) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    offer jsonb;
    begins timestamptz;
    new_id uuid;
  BEGIN
    IF app.user_id() IS NULL OR NOT app.operates_profile(p_profile) THEN
      RAISE EXCEPTION 'payment_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM app.lock_profiles(p_profile);
    offer := app.included_boosts(p_profile);
    IF offer IS NULL THEN
      RAISE EXCEPTION 'boost_none_left' USING ERRCODE = 'check_violation';
    END IF;
    IF p_left IS DISTINCT FROM (offer->>'left')::integer THEN
      RAISE EXCEPTION 'boost_changed' USING ERRCODE = 'check_violation';
    END IF;
    IF offer->>'blocked' IS NOT NULL THEN
      RAISE EXCEPTION '%', 'boost_' || (offer->>'blocked') USING ERRCODE = 'check_violation';
    END IF;
    begins := (offer->>'startsAt')::timestamptz;
    INSERT INTO profile_promotion (profile_id, kind, source, entitlement_event_id, starts_at, ends_at, created_by_user_id)
      VALUES (p_profile, 'boost', 'included', (offer->>'termId')::uuid, begins, app.term_end(begins, 7), app.user_id())
      RETURNING id INTO new_id;
    RETURN new_id;
  END
  $$;
--> statement-breakpoint
-- A plan that is cut short (replaced, refunded or ended by the owner) takes its included Boost that still waits. One that
-- already runs finishes, and so does one that waits when the term simply runs out.
CREATE FUNCTION app.end_waiting_included_boost() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    UPDATE profile_promotion pr SET ended_at = now(), end_reason = 'plan_ended'
      WHERE pr.profile_id = NEW.profile_id AND pr.source = 'included' AND pr.ended_at IS NULL AND pr.starts_at > now()
        AND NOT EXISTS (SELECT 1 FROM app.plan_terms(NEW.profile_id) t WHERE coalesce(t.moved_from_id, t.id) = pr.entitlement_event_id)
        AND EXISTS (SELECT 1 FROM entitlement_event e
                    WHERE coalesce(e.moved_from_id, e.id) = pr.entitlement_event_id AND e.ends_at > now());
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER entitlement_event_waiting_boost AFTER INSERT ON entitlement_event
  FOR EACH ROW EXECUTE FUNCTION app.end_waiting_included_boost();
--> statement-breakpoint
-- ===== Ending, moving up and giving time back ==========================================================================

-- Ends every Boost that runs or waits (internal).
CREATE FUNCTION app.end_boosts(p_profile uuid, p_reason promotion_end_reason) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    ended integer;
  BEGIN
    UPDATE profile_promotion SET ended_at = now(), end_reason = p_reason WHERE id IN (SELECT id FROM app.live_boosts(p_profile));
    GET DIAGNOSTICS ended = ROW_COUNT;
    RETURN ended;
  END
  $$;
--> statement-breakpoint
-- When the Boost that ran was ended early, the one that waits starts now with its full length (internal).
CREATE FUNCTION app.start_waiting_boost(p_profile uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    WITH sooner AS (SELECT min(starts_at) - now() AS gap FROM app.live_boosts(p_profile))
    UPDATE profile_promotion SET starts_at = starts_at - sooner.gap, ends_at = ends_at - sooner.gap
      FROM sooner WHERE sooner.gap > interval '0' AND id IN (SELECT id FROM app.live_boosts(p_profile))
  $$;
--> statement-breakpoint
-- The profile could not be seen from p_from to p_to, which staff undid: the Boost of that time gets back what it lost, and
-- one behind it moves by as much (internal).
CREATE FUNCTION app.give_back_boost_time(p_profile uuid, p_from timestamptz, p_to timestamptz) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    b profile_promotion%ROWTYPE;
    begins timestamptz;
    finishes timestamptz;
  BEGIN
    IF p_from IS NULL OR p_to <= p_from THEN
      RETURN;
    END IF;
    FOR b IN SELECT * FROM profile_promotion
             WHERE profile_id = p_profile AND kind = 'boost' AND ended_at IS NULL AND ends_at > p_from
             ORDER BY starts_at, created_at LOOP
      IF finishes IS NULL THEN
        EXIT WHEN b.starts_at >= p_to;
        begins := b.starts_at;
        finishes := p_to + (b.ends_at - greatest(p_from, b.starts_at));
      ELSE
        begins := greatest(finishes, b.starts_at);
        finishes := begins + (b.ends_at - b.starts_at);
      END IF;
      UPDATE profile_promotion SET starts_at = begins, ends_at = finishes WHERE id = b.id;
    END LOOP;
  END
  $$;
--> statement-breakpoint
-- As 0032: a refund says so, and the Boost that waits moves up.
CREATE OR REPLACE FUNCTION app.end_refunded_promotion() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    IF NEW.status = 'refunded' AND OLD.status <> 'refunded' AND NEW.product = 'boost' THEN
      UPDATE profile_promotion SET ended_at = now(), end_reason = 'refund'
        WHERE payment_submission_id = NEW.id AND ended_at IS NULL AND ends_at > now();
      IF NEW.profile_id IS NOT NULL THEN
        PERFORM app.start_waiting_boost(NEW.profile_id);
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
-- As 0032, and the Boost that waits moves up.
CREATE OR REPLACE FUNCTION app.end_promotion(p_promotion uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    target uuid;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    UPDATE profile_promotion SET ended_at = now(), end_reason = 'owner'
      WHERE id = p_promotion AND ended_at IS NULL AND ends_at > now() RETURNING profile_id INTO target;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'promotion_not_live' USING ERRCODE = 'no_data_found';
    END IF;
    PERFORM app.start_waiting_boost(target);
  END
  $$;
--> statement-breakpoint
-- As 0021, giving back the Boost time when a hidden profile shows again. Time it was also suspended for is given back when the
-- suspension is lifted.
CREATE OR REPLACE FUNCTION app.apply_moderation(p_profile uuid, p_photo uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    hide boolean := app.report_threshold_met(p_profile, p_photo)
      OR EXISTS (SELECT 1 FROM report WHERE status = 'upheld' AND target_profile_id = p_profile
                 AND target_photo_id IS NOT DISTINCT FROM p_photo)
      OR (p_photo IS NOT NULL AND EXISTS (SELECT 1 FROM photo WHERE id = p_photo AND staff_hidden_at IS NOT NULL));
    was profile%ROWTYPE;
  BEGIN
    IF p_photo IS NOT NULL THEN
      UPDATE photo SET moderation_status = CASE WHEN hide THEN 'hidden'::photo_moderation_status
                                                ELSE 'visible'::photo_moderation_status END
        WHERE id = p_photo;
    ELSE
      SELECT * INTO was FROM profile WHERE id = p_profile;
      UPDATE profile SET moderation_hidden_at = CASE WHEN hide THEN now() END
        WHERE id = p_profile AND (moderation_hidden_at IS NULL) = hide;
      IF NOT hide THEN
        PERFORM app.give_back_boost_time(p_profile, was.moderation_hidden_at, coalesce(was.suspended_at, now()));
      END IF;
    END IF;
    RETURN hide;
  END
  $$;
--> statement-breakpoint
-- As 0045: a moved term names the event that first gave it, and the Boost gets back the time the suspension took.
CREATE OR REPLACE FUNCTION app.unsuspend_profile_now(p_profile uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    p profile%ROWTYPE;
    e entitlement_event%ROWTYPE;
    terms entitlement_event[];
    paused interval;
    first boolean := true;
  BEGIN
    PERFORM app.lock_profiles(p_profile);
    SELECT * INTO p FROM profile WHERE id = p_profile FOR UPDATE;
    IF NOT FOUND OR p.status <> 'suspended' THEN
      RETURN false;
    END IF;
    -- Read first: the replacement below starts the history afresh.
    terms := ARRAY(SELECT t FROM app.plan_terms(p_profile) t WHERE t.ends_at > p.suspended_at ORDER BY t.starts_at, t.seq);
    FOREACH e IN ARRAY terms LOOP
      IF first THEN
        -- A term that began during the suspension lost only the time since then.
        paused := now() - greatest(p.suspended_at, e.starts_at);
      END IF;
      EXIT WHEN paused <= interval '0';
      INSERT INTO entitlement_event (profile_id, kind, plan_id, payment_submission_id, starts_at, ends_at, daily_request_cap,
                                     monthly_request_cap, shortlist_limit, included_boosts, moved, moved_from_id,
                                     actor_user_id, reason)
        VALUES (p_profile, (CASE WHEN first THEN 'replace' ELSE 'renewal' END)::entitlement_kind, e.plan_id,
                e.payment_submission_id, CASE WHEN first THEN e.starts_at ELSE e.starts_at + paused END, e.ends_at + paused,
                e.daily_request_cap, e.monthly_request_cap, e.shortlist_limit, e.included_boosts, true, coalesce(e.moved_from_id, e.id),
                app.user_id(), 'suspension_lifted');
      first := false;
    END LOOP;
    PERFORM app.give_back_boost_time(p_profile, p.suspended_at, least(now(), coalesce(p.moderation_hidden_at, now())));
    UPDATE profile
      SET status = coalesce(suspended_from, 'paused'), suspended_from = NULL, suspended_at = NULL, suspension_reason = NULL,
          suspended_with_account = false
      WHERE id = p_profile;
    RETURN true;
  END
  $$;
--> statement-breakpoint
-- As 0045: the renewal brought forward names the event that first gave it.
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
      jsonb_build_object('reference', pay.reference, 'planName', pay.plan_name, 'planEnded', ended,
                         'renewalRemoved', removed, 'renewalEndsAt', next_term.ends_at));
    RETURN jsonb_build_object('planEnded', ended, 'renewalRemoved', removed, 'renewalEndsAt', next_term.ends_at);
  END
  $$;
--> statement-breakpoint
-- As 0007: the profile's Boosts end with its plan (the member was warned).
CREATE OR REPLACE FUNCTION app.mark_engaged(p_profile uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    IF NOT (app.can_edit_profile(p_profile) OR app.is_candidate_of(p_profile)) THEN
      RAISE EXCEPTION 'profile_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM app.lock_profiles(p_profile);
    IF NOT EXISTS (SELECT 1 FROM profile WHERE id = p_profile AND status IN ('published', 'paused')) THEN
      RAISE EXCEPTION 'profile_not_engageable' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE profile SET status = 'engaged_or_married' WHERE id = p_profile;
    PERFORM app.end_boosts(p_profile, 'engaged_or_married');
    IF app.has_active_entitlement(p_profile) THEN
      INSERT INTO entitlement_event (profile_id, kind, actor_user_id, reason)
        VALUES (p_profile, 'forfeit', app.user_id(), 'engaged_or_married');
    END IF;
    UPDATE interest
      SET status = CASE WHEN sender_profile_id = p_profile THEN 'withdrawn'::interest_status ELSE 'declined'::interest_status END,
          responded_at = now()
      WHERE status = 'pending' AND (sender_profile_id = p_profile OR receiver_profile_id = p_profile);
  END
  $$;
--> statement-breakpoint
-- As 0011: an upheld report, about the profile or one of its photos, ends the profile's Boosts.
CREATE OR REPLACE FUNCTION app.review_report(p_report uuid, p_decision report_status, p_note text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    r report%ROWTYPE;
  BEGIN
    IF NOT app.is_staff() THEN
      RAISE EXCEPTION 'report_staff_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_decision NOT IN ('upheld', 'dismissed') THEN
      RAISE EXCEPTION 'report_decision_invalid' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO r FROM report WHERE id = p_report;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'report_not_found' USING ERRCODE = 'no_data_found';
    END IF;
    IF r.target_profile_id IS NOT NULL THEN
      PERFORM app.lock_profiles(r.target_profile_id);
    END IF;
    UPDATE report SET status = p_decision, reviewed_by_user_id = app.user_id(), reviewed_at = now(),
                      staff_note = nullif(btrim(p_note), '')
      WHERE id = p_report AND status = 'open';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'report_already_decided' USING ERRCODE = 'check_violation';
    END IF;
    IF r.target_profile_id IS NULL THEN
      RETURN false;
    END IF;
    IF p_decision = 'upheld' AND r.category IN ('explicit_content', 'minor_safety', 'threat', 'scam') THEN
      UPDATE retained_identity SET banned = true WHERE r.target_profile_id = ANY (profile_ids) AND NOT banned;
    END IF;
    IF p_decision = 'upheld' THEN
      PERFORM app.end_boosts(r.target_profile_id, 'violation');
    END IF;
    RETURN app.apply_moderation(r.target_profile_id, r.target_photo_id);
  END
  $$;
--> statement-breakpoint
-- ===== Paying ===========================================================================================================

-- As 0047, asking whether Boosts are on sale.
CREATE OR REPLACE FUNCTION app.start_product_payment(p_profile uuid, p_product payment_product, p_channel payment_channel, p_refund_terms text) RETURNS uuid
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
      blocked := app.boost_sale_blocked(p_profile);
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
-- As 0034: the Boost says it was paid for, and the email knows whether it waits.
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
-- As 0047, plus why a Boost ended.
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
                 'promotion', (SELECT jsonb_build_object('startsAt', pr.starts_at, 'endsAt', pr.ends_at, 'endedAt', pr.ended_at,
                                                     'endReason', pr.end_reason)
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
REVOKE ALL ON FUNCTION app.live_boosts(uuid), app.boosted_profiles(), app.boost_sale_blocked(uuid), app.included_boosts(uuid),
  app.start_included_boost(uuid, integer), app.end_waiting_included_boost(), app.end_boosts(uuid, promotion_end_reason),
  app.start_waiting_boost(uuid), app.give_back_boost_time(uuid, timestamptz, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.boosted_profiles(), app.boost_sale_blocked(uuid), app.included_boosts(uuid),
  app.start_included_boost(uuid, integer) TO fh_app;
--> statement-breakpoint
-- Discover asks for the set above instead.
DROP FUNCTION app.is_boosted(uuid);
