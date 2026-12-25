-- Pricing v1.1, phase pr-2 (docs/PRICING-V1.1-PLAN.md; owner, 24 and 25 Dec 2026): a renewal starts when the current term
-- ends, an upgrade shows the days and value it loses, both Premium plans are one tier, and the 72 hours after the end are
-- for a renewal only. Until now the newest plan event alone decided access; now app.plan_terms reads the whole history.
-- 'renewal' (entitlement_kind) is new in 0044 and so is only named inside plpgsql bodies, which Postgres checks when they
-- first run, after this migration has committed. SQL bodies compare kind::text instead.

-- ===== One tier ========================================================================================================

-- Premium 3 and 6 months renew into each other. Plans the owner added keep their own level.
UPDATE plan SET level = three.level, updated_at = now()
  FROM (SELECT level FROM plan WHERE id = 'premium_3m') AS three
  WHERE plan.id = 'premium_6m' AND plan.level <> three.level;
--> statement-breakpoint
-- ===== Which plan applies now ==========================================================================================

-- The terms that still count for a profile: past, current and waiting. The last grant, replacement, revoke or forfeit
-- starts afresh; renewals after it add their terms; a refund removes the term its payment bought.
CREATE FUNCTION app.plan_terms(target uuid) RETURNS SETOF entitlement_event
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT e.* FROM entitlement_event e
    WHERE e.profile_id = target AND e.starts_at IS NOT NULL
      AND e.seq >= coalesce((SELECT max(b.seq) FROM entitlement_event b
                             WHERE b.profile_id = target AND b.kind::text NOT IN ('renewal', 'refund')), 0)
      AND NOT EXISTS (SELECT 1 FROM entitlement_event r
                      WHERE r.profile_id = target AND r.kind = 'refund' AND r.seq > e.seq
                        AND (r.payment_submission_id = e.payment_submission_id OR r.payment_submission_id IS NULL))
  $$;
--> statement-breakpoint
-- The term that applies now, if any. After its end a term still applies for up to 72 hours (the rule on the Rules screen),
-- counted from that end, while a renewal receipt sent before it waits for review. A rejection ends that at once.
CREATE FUNCTION app.current_plan_term(target uuid) RETURNS SETOF entitlement_event
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT t.* FROM app.plan_terms(target) t
    WHERE t.starts_at <= now()
      AND (now() < t.ends_at
           OR (now() < app.term_end(t.ends_at, app.setting_int('renewal_grace_days', 3))
               AND EXISTS (SELECT 1 FROM payment_submission s
                           WHERE s.profile_id = target AND s.product = 'plan' AND s.change_kind = 'renewal'
                             AND s.status IN ('pending_review', 'held') AND s.proof_submitted_at <= t.ends_at)))
    ORDER BY t.starts_at DESC, t.seq DESC LIMIT 1
  $$;
--> statement-breakpoint
-- As 0032, from the one answer above.
CREATE OR REPLACE FUNCTION app.has_active_entitlement(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$ SELECT EXISTS (SELECT 1 FROM app.current_plan_term(target)) $$;
--> statement-breakpoint
-- Where the 30-day block for a monthly limit starts now. The hours after a term's end stay in its last block, so a
-- Starter keeps to 30 requests for the term.
CREATE FUNCTION app.request_block_start(starts timestamptz, ends timestamptz) RETURNS timestamptz
  LANGUAGE sql STABLE
  AS $$
    SELECT app.term_end(starts, 30 * greatest(0, least(floor(extract(epoch FROM now() - starts) / 2592000),
                                                       ceil(extract(epoch FROM ends - starts) / 2592000) - 1))::integer)
  $$;
--> statement-breakpoint
-- The same answer for the screens: the term in force with its limits, a renewal that waits, or the plan that ran out last.
CREATE FUNCTION app.plan_state(p_profile uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    cur entitlement_event%ROWTYPE;
    item plan%ROWTYPE;
    is_active boolean;
  BEGIN
    IF NOT (app.operates_profile(p_profile) OR app.is_owner()) THEN
      RAISE EXCEPTION 'payment_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO cur FROM app.current_plan_term(p_profile);
    is_active := FOUND;
    IF NOT is_active THEN
      SELECT * INTO cur FROM app.plan_terms(p_profile) t WHERE t.ends_at <= now() ORDER BY t.ends_at DESC, t.seq DESC LIMIT 1;
      IF NOT FOUND THEN
        RETURN NULL;
      END IF;
    END IF;
    SELECT * INTO item FROM plan WHERE id = cur.plan_id;
    RETURN jsonb_build_object(
      'active', is_active, 'planId', cur.plan_id, 'planName', item.name, 'level', item.level,
      'startsAt', cur.starts_at, 'endsAt', cur.ends_at, 'inGrace', is_active AND cur.ends_at <= now(),
      'graceEndsAt', CASE WHEN is_active AND cur.ends_at <= now()
                          THEN app.term_end(cur.ends_at, app.setting_int('renewal_grace_days', 3)) END,
      'dailyCap', coalesce(cur.daily_request_cap, item.daily_request_cap),
      'monthlyCap', coalesce(cur.monthly_request_cap, item.monthly_request_cap),
      'blockStart', app.request_block_start(cur.starts_at, cur.ends_at),
      'renewal', (SELECT jsonb_build_object('planId', w.plan_id, 'planName', wp.name, 'startsAt', w.starts_at, 'endsAt', w.ends_at)
                  FROM app.plan_terms(p_profile) w LEFT JOIN plan wp ON wp.id = w.plan_id
                  WHERE w.starts_at > now() ORDER BY w.starts_at LIMIT 1));
  END
  $$;
--> statement-breakpoint
-- As 0042, from the term in force.
CREATE OR REPLACE FUNCTION app.shortlist_limit(p_profile uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT CASE WHEN app.has_active_entitlement(p_profile)
      THEN (SELECT shortlist_limit::integer FROM app.current_plan_term(p_profile))
      ELSE app.setting_int('shortlist_limit', 10) END
  $$;
--> statement-breakpoint
-- As 0007: the limits and the 30-day block come from the term in force.
CREATE OR REPLACE FUNCTION app.send_interest(p_sender uuid, p_receiver uuid, p_consent text, p_key text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    existing interest%ROWTYPE;
    ent record;
    day_start timestamptz;
    new_id uuid;
  BEGIN
    IF NOT app.can_manage_interests(p_sender) THEN
      RAISE EXCEPTION 'interest_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM app.lock_profiles(p_sender, p_receiver);
    IF p_key IS NOT NULL THEN
      SELECT * INTO existing FROM interest WHERE idempotency_key = p_key;
      IF FOUND THEN
        IF existing.sender_profile_id = p_sender AND existing.receiver_profile_id = p_receiver THEN
          RETURN existing.id;
        END IF;
        RAISE EXCEPTION 'interest_key_reused' USING ERRCODE = 'unique_violation';
      END IF;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM profile WHERE id = p_sender AND status = 'published' AND moderation_hidden_at IS NULL) THEN
      RAISE EXCEPTION 'interest_sender_not_published' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT app.has_active_entitlement(p_sender) THEN
      RAISE EXCEPTION 'interest_needs_plan' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF app.operates_profile(p_receiver) OR NOT app.can_browse(p_receiver) THEN
      RAISE EXCEPTION 'interest_receiver_unavailable' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM connection WHERE ended_at IS NULL
               AND profile_low = least(p_sender, p_receiver) AND profile_high = greatest(p_sender, p_receiver)) THEN
      RAISE EXCEPTION 'interest_already_connected' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM interest WHERE status = 'pending'
               AND pair_low = least(p_sender, p_receiver) AND pair_high = greatest(p_sender, p_receiver)) THEN
      RAISE EXCEPTION 'interest_already_pending' USING ERRCODE = 'check_violation';
    END IF;
    IF app.pair_cooldown_until(p_sender, p_receiver) > now() THEN
      RAISE EXCEPTION 'interest_cooldown' USING ERRCODE = 'check_violation';
    END IF;
    SELECT app.request_block_start(e.starts_at, e.ends_at) AS block_start, coalesce(e.daily_request_cap, p.daily_request_cap) AS daily,
           coalesce(e.monthly_request_cap, p.monthly_request_cap) AS monthly
      INTO ent
      FROM app.current_plan_term(p_sender) e LEFT JOIN plan p ON p.id = e.plan_id;
    day_start := date_trunc('day', now() AT TIME ZONE 'Asia/Colombo') AT TIME ZONE 'Asia/Colombo';
    IF (SELECT count(*) FROM quota_ledger WHERE profile_id = p_sender AND charged_at >= day_start) >= ent.daily THEN
      RAISE EXCEPTION 'interest_daily_limit' USING ERRCODE = 'check_violation';
    END IF;
    IF ent.monthly IS NOT NULL THEN
      IF (SELECT count(*) FROM quota_ledger WHERE profile_id = p_sender AND charged_at >= ent.block_start) >= ent.monthly THEN
        RAISE EXCEPTION 'interest_monthly_limit' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    INSERT INTO interest (sender_profile_id, receiver_profile_id, sender_user_id, share_consent_version, idempotency_key)
      VALUES (p_sender, p_receiver, app.user_id(), p_consent, p_key)
      RETURNING id INTO new_id;
    INSERT INTO quota_ledger (profile_id, interest_id) VALUES (p_sender, new_id);
    RETURN new_id;
  END
  $$;
--> statement-breakpoint
-- ===== What buying a plan does =========================================================================================
DROP FUNCTION app.plan_change(uuid, text, boolean);
--> statement-breakpoint
-- No plan in force: a new term from the approval. A higher level: an upgrade that replaces the plan on approval; its unused
-- days, and those of a renewal that waits, are lost, and their value is the price paid x time left / term. The same level:
-- a renewal in the last 7 days, starting when the current term ends; one at most waits. A lower level: blocked while a
-- plan is in force. Retired plans are not sold; approval passes p_any_plan so a quote already paid for still counts.
-- For p_payment, already paid: a renewal is not early any more, because it takes nothing away; and one whose receipt came
-- before the end counts from that end while the 72 hours last, so they are not free extra time.
CREATE FUNCTION app.plan_change(p_profile uuid, p_plan text, p_any_plan boolean DEFAULT false, p_payment uuid DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    wanted plan%ROWTYPE;
    cur entitlement_event%ROWTYPE;
    cur_level integer;
    opens timestamptz;
    from_end timestamptz;
    lost integer := 0;
    lost_values jsonb := '[]';
    kind text;
    reason text;
  BEGIN
    IF NOT (app.operates_profile(p_profile) OR app.is_owner()) THEN
      RAISE EXCEPTION 'payment_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO wanted FROM plan WHERE id = p_plan;
    IF NOT FOUND OR NOT (wanted.active OR p_any_plan) THEN
      RETURN jsonb_build_object('kind', 'blocked', 'reason', 'plan_unavailable', 'lostDays', 0, 'lostValues', lost_values,
                                'renewalOpensAt', NULL, 'startsAt', NULL);
    END IF;
    SELECT * INTO cur FROM app.plan_terms(p_profile) t
      WHERE t.starts_at <= now() AND now() < t.ends_at ORDER BY t.starts_at DESC, t.seq DESC LIMIT 1;
    IF NOT FOUND THEN
      kind := 'new';
      SELECT ended.ends_at INTO from_end
        FROM payment_submission s,
             (SELECT max(t.ends_at) AS ends_at FROM app.plan_terms(p_profile) t WHERE t.ends_at <= now()) ended
        WHERE s.id = p_payment AND s.profile_id = p_profile AND s.change_kind = 'renewal' AND s.proof_submitted_at <= ended.ends_at
          AND now() < app.term_end(ended.ends_at, app.setting_int('renewal_grace_days', 3));
      IF from_end IS NOT NULL THEN
        kind := 'renewal';
      END IF;
    ELSE
      cur_level := coalesce((SELECT level FROM plan WHERE id = cur.plan_id), 0);
      IF wanted.level > cur_level THEN
        kind := 'upgrade';
        WITH unused AS (
          SELECT extract(epoch FROM t.ends_at - greatest(t.starts_at, now())) AS time_left, s.currency, s.amount_minor,
                 coalesce(s.term_days * 86400.0, extract(epoch FROM t.ends_at - t.starts_at)) AS term
          FROM app.plan_terms(p_profile) t
          LEFT JOIN payment_submission s ON s.id = t.payment_submission_id AND s.status = 'approved'
          WHERE t.ends_at > now()
        ), worth AS (
          SELECT currency, sum(round(amount_minor * least(1, time_left / term)))::bigint AS amount
          FROM unused WHERE currency IS NOT NULL GROUP BY currency
        )
        SELECT (SELECT ceil(sum(time_left) / 86400)::integer FROM unused),
               coalesce((SELECT jsonb_agg(jsonb_build_object('currency', currency, 'amountMinor', amount) ORDER BY currency)
                         FROM worth WHERE amount > 0), '[]')
          INTO lost, lost_values;
      ELSIF wanted.level < cur_level THEN
        kind := 'blocked';
        reason := 'downgrade';
      ELSE
        opens := app.term_end(cur.ends_at, -app.setting_int('renewal_window_days', 7));
        IF EXISTS (SELECT 1 FROM app.plan_terms(p_profile) t WHERE t.starts_at > now()) THEN
          kind := 'blocked';
          reason := 'renewal_waiting';
        ELSIF now() < opens AND p_payment IS NULL THEN
          kind := 'blocked';
          reason := 'renewal_window';
        ELSE
          kind := 'renewal';
          from_end := cur.ends_at;
        END IF;
      END IF;
    END IF;
    RETURN jsonb_build_object('kind', kind, 'reason', reason, 'lostDays', lost, 'lostValues', lost_values,
                              'renewalOpensAt', opens, 'startsAt', from_end);
  END
  $$;
--> statement-breakpoint
-- As 0042, keeping the value the member confirmed losing with the days.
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
        shortlist_limit, included_boosts, change_kind, lost_days_ack, lost_value_ack, refund_terms_version)
      VALUES (p_profile, app.user_id(), price.id, p_plan, price.currency, price.amount_minor, app.new_payment_reference(),
        p_channel, p_country, wanted.name, wanted.level, wanted.term_days, wanted.daily_request_cap,
        wanted.monthly_request_cap, wanted.shortlist_limit, wanted.included_boosts, change->>'kind', nullif(lost, 0),
        CASE WHEN lost > 0 THEN change->'lostValues' END, p_refund_terms)
      RETURNING id INTO new_id;
    UPDATE member_account SET residence_country = p_country WHERE user_id = app.user_id();
    RETURN new_id;
  END
  $$;
--> statement-breakpoint
-- As 0042: a renewal adds its term after the current one instead of replacing it, and a renewal whose receipt came in time
-- counts from the end of the old term while the 72 hours last. Anything else starts now.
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
    starts timestamptz;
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
      SELECT * INTO ent FROM entitlement_event WHERE payment_submission_id = p_payment AND starts_at IS NOT NULL
        ORDER BY seq LIMIT 1;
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
    change := app.plan_change(pay.profile_id, pay.plan_id, true, p_payment);
    IF change->>'kind' = 'blocked' THEN
      RAISE EXCEPTION '%', CASE change->>'reason' WHEN 'downgrade' THEN 'plan_change_downgrade'
                                                  WHEN 'renewal_waiting' THEN 'plan_change_renewal_waiting'
                                                  ELSE 'plan_unavailable' END
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO item FROM plan WHERE id = pay.plan_id;
    starts := coalesce((change->>'startsAt')::timestamptz, now());
    quoted := pay.term_days IS NOT NULL OR pay.term_months IS NOT NULL;
    INSERT INTO entitlement_event (profile_id, kind, plan_id, payment_submission_id, starts_at, ends_at,
                                   daily_request_cap, monthly_request_cap, shortlist_limit, included_boosts,
                                   actor_user_id, reason)
      VALUES (pay.profile_id, (CASE change->>'kind' WHEN 'new' THEN 'grant' WHEN 'renewal' THEN 'renewal' ELSE 'replace' END)::entitlement_kind,
              pay.plan_id, p_payment, starts,
              CASE WHEN pay.term_days IS NULL AND pay.term_months IS NOT NULL THEN app.plan_term_end(starts, pay.term_months)
                   ELSE app.term_end(starts, coalesce(pay.term_days, item.term_days)) END,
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
                         'profileName', (SELECT display_name FROM profile WHERE id = pay.profile_id), 'startsAt', ent.starts_at,
                         'endsAt', ent.ends_at, 'waiting', ent.starts_at > now()));
    RETURN jsonb_build_object('status', 'approved', 'entitlementId', ent.id, 'kind', ent.kind, 'startsAt', ent.starts_at,
                              'endsAt', ent.ends_at, 'lostDays', (change->>'lostDays')::integer, 'lostValues', change->'lostValues');
  END
  $$;
--> statement-breakpoint
-- As 0042, plus the value the member confirmed losing.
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
-- ===== Refund, suspension and the end of a plan with a renewal waiting =================================================

-- As 0011 and 0009: refunding a renewal that waits removes only that renewal. Refunding the term in force ends it, and a
-- renewal that waits, which was paid for separately, starts now and keeps its full length.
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
                                         monthly_request_cap, shortlist_limit, included_boosts, moved, actor_user_id, reason)
            VALUES (pay.profile_id, 'replace', next_term.plan_id, next_term.payment_submission_id, now(),
                    now() + (next_term.ends_at - next_term.starts_at), next_term.daily_request_cap, next_term.monthly_request_cap,
                    next_term.shortlist_limit, next_term.included_boosts, true, app.user_id(), 'renewal_brought_forward')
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
-- As 0009: revoking ends the plan in force and a renewal that waits.
CREATE OR REPLACE FUNCTION app.revoke_plan(p_profile uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'payment_owner_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF nullif(btrim(p_reason), '') IS NULL THEN
      RAISE EXCEPTION 'payment_reason_required' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM app.lock_profiles(p_profile);
    IF NOT app.has_active_entitlement(p_profile) THEN
      RAISE EXCEPTION 'plan_not_active' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO entitlement_event (profile_id, kind, plan_id, actor_user_id, reason)
      VALUES (p_profile, 'revoke',
              (SELECT plan_id FROM app.current_plan_term(p_profile)),
              app.user_id(), btrim(p_reason));
  END
  $$;
--> statement-breakpoint
-- As 0042: the time a suspension took is given back to the term in force and moves a renewal that waits by the same time.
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
                                     monthly_request_cap, shortlist_limit, included_boosts, moved, actor_user_id, reason)
        VALUES (p_profile, (CASE WHEN first THEN 'replace' ELSE 'renewal' END)::entitlement_kind, e.plan_id,
                e.payment_submission_id, CASE WHEN first THEN e.starts_at ELSE e.starts_at + paused END, e.ends_at + paused,
                e.daily_request_cap, e.monthly_request_cap, e.shortlist_limit, e.included_boosts, true, app.user_id(),
                'suspension_lifted');
      first := false;
    END LOOP;
    UPDATE profile
      SET status = coalesce(suspended_from, 'paused'), suspended_from = NULL, suspended_at = NULL, suspension_reason = NULL,
          suspended_with_account = false
      WHERE id = p_profile;
    RETURN true;
  END
  $$;
--> statement-breakpoint
-- As 0011: the date shown before deleting is the end of all the time that would be lost, with a renewal that waits.
CREATE OR REPLACE FUNCTION app.account_profile_outcomes(p_user text)
  RETURNS TABLE (profile_id uuid, display_name text, outcome text, candidate_user_id text, candidate_name text,
                 manager_user_id text, plan_active boolean, plan_ends_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT p.id, p.display_name,
           CASE WHEN p.candidate_user_id IS NULL OR p.candidate_user_id = p_user THEN 'deleted' ELSE 'handed_over' END,
           p.candidate_user_id,
           CASE WHEN p.candidate_user_id <> p_user THEN nullif(cu.name, '') END,
           m.manager_user_id,
           app.has_active_entitlement(p.id),
           (SELECT max(e.ends_at) FROM app.plan_terms(p.id) e WHERE e.ends_at > now())
    FROM profile p
    LEFT JOIN profile_manager m ON m.profile_id = p.id AND m.revoked_at IS NULL
    LEFT JOIN auth_user cu ON cu.id = p.candidate_user_id
    WHERE p.status <> 'deleted' AND (p.candidate_user_id = p_user OR m.manager_user_id = p_user)
    ORDER BY p.created_at
  $$;
--> statement-breakpoint
DROP FUNCTION app.active_entitlement(uuid);
--> statement-breakpoint
-- The readers that take any profile stay closed to members; app.plan_state and app.plan_change check who asks.
REVOKE ALL ON FUNCTION app.plan_terms(uuid), app.current_plan_term(uuid), app.request_block_start(timestamptz, timestamptz),
  app.plan_state(uuid), app.plan_change(uuid, text, boolean, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.plan_state(uuid), app.plan_change(uuid, text, boolean, uuid) TO fh_app;
