-- Admin panel, phase admin-6 (docs/ADMIN-PANEL-PLAN.md): the rules the owner can change. They start at the values
-- decided in OWNER-DECISIONS (packages/shared/src/settings.ts has the same defaults and the bounds), and the database
-- rules below read the live value instead of a number written into them.

INSERT INTO platform_setting (key, value) VALUES
  ('request_cooldown_days', 7),
  ('shortlist_limit', 20),
  ('max_photos', 5),
  ('report_hide_serious', 1),
  ('report_hide_other', 3),
  ('renewal_window_days', 7),
  ('renewal_grace_days', 3),
  ('default_manager_capacity', 3)
ON CONFLICT (key) DO NOTHING;
--> statement-breakpoint

-- Everyone may read the rules (the member app shows them); only the owner changes one, naming themselves. Rows are
-- never added or removed through the API.
ALTER TABLE platform_setting ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, UPDATE ON platform_setting TO fh_app;
--> statement-breakpoint
CREATE POLICY platform_setting_select ON platform_setting FOR SELECT TO fh_app USING (true);
--> statement-breakpoint
CREATE POLICY platform_setting_update ON platform_setting FOR UPDATE TO fh_app
  USING (app.is_owner()) WITH CHECK (app.is_owner() AND updated_by_user_id = app.user_id());
--> statement-breakpoint

-- A rule's live value, or the fallback when its row is missing (it never should be).
CREATE FUNCTION app.setting_int(p_key text, p_fallback integer) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$ SELECT coalesce((SELECT value FROM platform_setting WHERE key = p_key), p_fallback) $$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.setting_int(text, integer) TO fh_app;
--> statement-breakpoint

-- Requests: the wait before the same pair can ask again (was 7 days).
CREATE OR REPLACE FUNCTION app.pair_cooldown_until(a uuid, b uuid) RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT CASE WHEN app.operates_profile(a) OR app.operates_profile(b) THEN (
      SELECT max(ended_at) + make_interval(days => app.setting_int('request_cooldown_days', 7)) FROM (
        SELECT responded_at FROM interest
          WHERE pair_low = least(a, b) AND pair_high = greatest(a, b) AND status IN ('declined', 'withdrawn')
        UNION ALL
        SELECT ended_at FROM connection
          WHERE profile_low = least(a, b) AND profile_high = greatest(a, b) AND ended_at IS NOT NULL
      ) AS ended(ended_at)) END
  $$;
--> statement-breakpoint

-- Reports: serious categories hide content once this many different members report it (was 1); any category once
-- this many different verified members do (was 3). Only open reports count.
CREATE OR REPLACE FUNCTION app.report_threshold_met(p_profile uuid, p_photo uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT (SELECT count(DISTINCT reporter_user_id) FROM report WHERE status = 'open' AND target_profile_id = p_profile
            AND target_photo_id IS NOT DISTINCT FROM p_photo
            AND category IN ('explicit_content', 'minor_safety', 'threat', 'scam')) >= app.setting_int('report_hide_serious', 1)
        OR (SELECT count(DISTINCT reporter_user_id) FROM report
            WHERE status = 'open' AND reporter_verified
              AND target_profile_id = p_profile AND target_photo_id IS NOT DISTINCT FROM p_photo) >= app.setting_int('report_hide_other', 3)
  $$;
--> statement-breakpoint

-- Plans: access continues this long while a renewal receipt sent in time waits for review (was 3 days).
CREATE OR REPLACE FUNCTION app.has_active_entitlement(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT coalesce((
      SELECT e.kind IN ('grant', 'replace') AND e.starts_at <= now()
         AND (now() < e.ends_at
              OR (now() < e.ends_at + make_interval(days => app.setting_int('renewal_grace_days', 3))
                  AND EXISTS (SELECT 1 FROM payment_submission s
                              WHERE s.profile_id = target AND s.status IN ('pending_review', 'held')
                                AND s.proof_submitted_at <= e.ends_at)))
      FROM entitlement_event e WHERE e.profile_id = target ORDER BY e.seq DESC LIMIT 1), false)
  $$;
--> statement-breakpoint

-- Plans: a renewal of the same level opens this many days before the end (was 7).
CREATE OR REPLACE FUNCTION app.plan_change(p_profile uuid, p_plan text, p_any_plan boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    wanted plan%ROWTYPE;
    cur entitlement_event%ROWTYPE;
    cur_level integer;
    lost integer;
    opens timestamptz;
  BEGIN
    IF NOT (app.operates_profile(p_profile) OR app.is_owner()) THEN
      RAISE EXCEPTION 'payment_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO wanted FROM plan WHERE id = p_plan;
    IF NOT FOUND OR NOT (wanted.active OR p_any_plan) THEN
      RETURN jsonb_build_object('kind', 'blocked', 'reason', 'plan_unavailable', 'lostDays', 0, 'renewalOpensAt', NULL);
    END IF;
    SELECT * INTO cur FROM app.active_entitlement(p_profile);
    IF NOT FOUND THEN
      RETURN jsonb_build_object('kind', 'new', 'reason', NULL, 'lostDays', 0, 'renewalOpensAt', NULL);
    END IF;
    cur_level := coalesce((SELECT level FROM plan WHERE id = cur.plan_id), 0);
    lost := ceil(extract(epoch FROM cur.ends_at - now()) / 86400)::integer;
    opens := cur.ends_at - make_interval(days => app.setting_int('renewal_window_days', 7));
    IF wanted.level > cur_level THEN
      RETURN jsonb_build_object('kind', 'upgrade', 'reason', NULL, 'lostDays', lost, 'renewalOpensAt', NULL);
    ELSIF wanted.level < cur_level THEN
      RETURN jsonb_build_object('kind', 'blocked', 'reason', 'downgrade', 'lostDays', 0, 'renewalOpensAt', NULL);
    ELSIF now() < opens THEN
      RETURN jsonb_build_object('kind', 'blocked', 'reason', 'renewal_window', 'lostDays', 0, 'renewalOpensAt', opens);
    END IF;
    RETURN jsonb_build_object('kind', 'renewal', 'reason', NULL, 'lostDays', lost, 'renewalOpensAt', opens);
  END
  $$;
--> statement-breakpoint

-- The shortlist without a plan (was 20).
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
    IF NOT app.has_active_entitlement(p_owner)
       AND (SELECT count(*) FROM shortlist WHERE owner_profile_id = p_owner) >= app.setting_int('shortlist_limit', 20) THEN
      RAISE EXCEPTION 'shortlist_full' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO shortlist (owner_profile_id, target_profile_id) VALUES (p_owner, p_target);
  END
  $$;
--> statement-breakpoint

-- Managers: a new account's limit is the rule's value then (was 3); an account's own limit (the owner may raise it)
-- decides afterwards.
ALTER TABLE member_account ALTER COLUMN max_managed_profiles SET DEFAULT app.setting_int('default_manager_capacity', 3);
--> statement-breakpoint
DROP POLICY member_account_insert ON member_account;
--> statement-breakpoint
CREATE POLICY member_account_insert ON member_account FOR INSERT TO fh_app
  WITH CHECK (user_id = app.user_id() AND status = 'active'
              AND max_managed_profiles = app.setting_int('default_manager_capacity', 3)
              AND NOT app.flag('signups_paused'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.enforce_manager_capacity() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    capacity integer;
    active_count integer;
  BEGIN
    IF NEW.revoked_at IS NOT NULL THEN RETURN NEW; END IF;
    PERFORM pg_advisory_xact_lock(hashtext('profile_manager:' || NEW.manager_user_id));
    SELECT coalesce((SELECT max_managed_profiles FROM member_account WHERE user_id = NEW.manager_user_id),
                    app.setting_int('default_manager_capacity', 3))
      INTO capacity;
    SELECT count(*) INTO active_count FROM profile_manager
      WHERE manager_user_id = NEW.manager_user_id AND revoked_at IS NULL AND id <> NEW.id;
    IF active_count >= capacity THEN
      RAISE EXCEPTION 'manager_capacity_reached' USING ERRCODE = 'check_violation',
        DETAIL = format('This manager already runs %s profiles (limit %s).', active_count, capacity);
    END IF;
    RETURN NEW;
  END
  $$;
