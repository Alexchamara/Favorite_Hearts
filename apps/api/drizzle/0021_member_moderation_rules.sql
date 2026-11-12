-- Admin panel, phase admin-4 (docs/ADMIN-PANEL-PLAN.md): staff moderation of members, profiles and photos.
--
-- Suspension (owner decision A5, 12 Nov 2026): the profile disappears (status 'suspended': not in discovery, not to
-- connections, no member edits) and its member cannot act, but connections and requests stay on record and plan time
-- stops. Lifting it puts the profile back in the status it had and moves the plan's end forward by the time it was
-- suspended. Suspending an account suspends the profiles that are its own (it is the candidate, or it created the
-- profile and no candidate has joined); those come back with the account. Profiles suspended on their own stay so.
--
-- Photos: staff can hide one themselves, whatever its reports say. "Restore" on reported content dismisses its open
-- reports (with the staff note) and shows it again unless a report about it was upheld.
--
-- Every function checks the staff role itself (app.is_staff), as the API does before it; the API writes the audit row.

CREATE OR REPLACE FUNCTION app.apply_moderation(p_profile uuid, p_photo uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    hide boolean := app.report_threshold_met(p_profile, p_photo)
      OR EXISTS (SELECT 1 FROM report WHERE status = 'upheld' AND target_profile_id = p_profile
                 AND target_photo_id IS NOT DISTINCT FROM p_photo)
      OR (p_photo IS NOT NULL AND EXISTS (SELECT 1 FROM photo WHERE id = p_photo AND staff_hidden_at IS NOT NULL));
  BEGIN
    IF p_photo IS NOT NULL THEN
      UPDATE photo SET moderation_status = CASE WHEN hide THEN 'hidden'::photo_moderation_status
                                                ELSE 'visible'::photo_moderation_status END
        WHERE id = p_photo;
    ELSE
      UPDATE profile SET moderation_hidden_at = CASE WHEN hide THEN now() END
        WHERE id = p_profile AND (moderation_hidden_at IS NULL) = hide;
    END IF;
    RETURN hide;
  END
  $$;
--> statement-breakpoint

-- ===== Suspension, the shared steps (internal) ================================================================

CREATE FUNCTION app.suspend_profile_now(p_profile uuid, p_reason text, p_with_account boolean) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    PERFORM app.lock_profiles(p_profile);
    UPDATE profile
      SET suspended_from = status, status = 'suspended', suspended_at = now(), suspension_reason = p_reason,
          suspended_with_account = p_with_account
      WHERE id = p_profile AND status NOT IN ('suspended', 'deleted');
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
-- The plan that was running when the profile was suspended continues for the time it lost: a 'replace' event with
-- the same plan and limits and a later end. A plan that had already ended before the suspension gets nothing.
CREATE FUNCTION app.unsuspend_profile_now(p_profile uuid) RETURNS boolean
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
                                     actor_user_id, reason)
        VALUES (p_profile, 'replace', e.plan_id, e.starts_at, e.ends_at + paused, e.daily_request_cap, e.monthly_request_cap,
                app.user_id(), 'suspension_lifted');
    END IF;
    UPDATE profile
      SET status = coalesce(suspended_from, 'paused'), suspended_from = NULL, suspended_at = NULL, suspension_reason = NULL,
          suspended_with_account = false
      WHERE id = p_profile;
    RETURN true;
  END
  $$;
--> statement-breakpoint
-- An account's own profiles: it is the candidate, or it created the profile and no candidate has joined.
CREATE FUNCTION app.own_profiles_of(p_user text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT id FROM profile
    WHERE status <> 'deleted' AND (candidate_user_id = p_user OR (created_by_user_id = p_user AND candidate_user_id IS NULL))
  $$;
--> statement-breakpoint

-- ===== What staff call ========================================================================================

CREATE FUNCTION app.suspend_profile(p_profile uuid, p_reason text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    IF NOT app.is_staff() THEN
      RAISE EXCEPTION 'moderation_staff_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF char_length(btrim(coalesce(p_reason, ''))) < 3 THEN
      RAISE EXCEPTION 'moderation_reason_required' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM profile WHERE id = p_profile AND status <> 'deleted') THEN
      RAISE EXCEPTION 'moderation_profile_not_found' USING ERRCODE = 'no_data_found';
    END IF;
    RETURN app.suspend_profile_now(p_profile, btrim(p_reason), false);
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION app.unsuspend_profile(p_profile uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    IF NOT app.is_staff() THEN
      RAISE EXCEPTION 'moderation_staff_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- A profile that went with its account comes back with the account.
    IF EXISTS (SELECT 1 FROM profile p JOIN member_account a ON a.status = 'suspended'
                 AND a.user_id IN (p.candidate_user_id, p.created_by_user_id)
               WHERE p.id = p_profile AND p.suspended_with_account) THEN
      RAISE EXCEPTION 'moderation_account_suspended' USING ERRCODE = 'check_violation';
    END IF;
    RETURN app.unsuspend_profile_now(p_profile);
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION app.suspend_account(p_user text, p_reason text) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    item uuid;
    changed integer := 0;
  BEGIN
    IF NOT app.is_staff() THEN
      RAISE EXCEPTION 'moderation_staff_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF char_length(btrim(coalesce(p_reason, ''))) < 3 THEN
      RAISE EXCEPTION 'moderation_reason_required' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM staff_member WHERE user_id = p_user) THEN
      RAISE EXCEPTION 'account_is_staff' USING ERRCODE = 'insufficient_privilege';
    END IF;
    UPDATE member_account SET status = 'suspended', suspended_at = now(), suspension_reason = btrim(p_reason), updated_at = now()
      WHERE user_id = p_user AND status = 'active';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'moderation_account_not_active' USING ERRCODE = 'check_violation';
    END IF;
    FOR item IN SELECT * FROM app.own_profiles_of(p_user) LOOP
      IF app.suspend_profile_now(item, btrim(p_reason), true) THEN
        changed := changed + 1;
      END IF;
    END LOOP;
    RETURN changed;
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION app.unsuspend_account(p_user text) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    item uuid;
    changed integer := 0;
  BEGIN
    IF NOT app.is_staff() THEN
      RAISE EXCEPTION 'moderation_staff_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    UPDATE member_account SET status = 'active', suspended_at = NULL, suspension_reason = NULL, updated_at = now()
      WHERE user_id = p_user AND status = 'suspended';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'moderation_account_not_suspended' USING ERRCODE = 'check_violation';
    END IF;
    FOR item IN SELECT id FROM profile WHERE id IN (SELECT * FROM app.own_profiles_of(p_user)) AND suspended_with_account LOOP
      IF app.unsuspend_profile_now(item) THEN
        changed := changed + 1;
      END IF;
    END LOOP;
    RETURN changed;
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION app.set_photo_hidden(p_photo uuid, p_hidden boolean) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    target uuid;
  BEGIN
    IF NOT app.is_staff() THEN
      RAISE EXCEPTION 'moderation_staff_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT profile_id INTO target FROM photo WHERE id = p_photo;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'moderation_photo_not_found' USING ERRCODE = 'no_data_found';
    END IF;
    PERFORM app.lock_profiles(target);
    UPDATE photo SET staff_hidden_at = CASE WHEN p_hidden THEN coalesce(staff_hidden_at, now()) END WHERE id = p_photo;
    RETURN app.apply_moderation(target, p_photo);
  END
  $$;
--> statement-breakpoint
-- Restoring wrongly hidden content: every open report about it is dismissed with the note, the staff hide (photos)
-- is lifted, and it shows again unless a report about it was upheld. Returns whether it is still hidden.
CREATE FUNCTION app.restore_content(p_profile uuid, p_photo uuid, p_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    dismissed integer;
    hidden boolean;
  BEGIN
    IF NOT app.is_staff() THEN
      RAISE EXCEPTION 'moderation_staff_only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF char_length(btrim(coalesce(p_note, ''))) < 3 THEN
      RAISE EXCEPTION 'moderation_reason_required' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM profile WHERE id = p_profile AND status <> 'deleted')
       OR (p_photo IS NOT NULL AND NOT EXISTS (SELECT 1 FROM photo WHERE id = p_photo AND profile_id = p_profile)) THEN
      RAISE EXCEPTION 'moderation_profile_not_found' USING ERRCODE = 'no_data_found';
    END IF;
    PERFORM app.lock_profiles(p_profile);
    UPDATE report SET status = 'dismissed', reviewed_by_user_id = app.user_id(), reviewed_at = now(), staff_note = btrim(p_note)
      WHERE status = 'open' AND target_profile_id = p_profile AND target_photo_id IS NOT DISTINCT FROM p_photo;
    GET DIAGNOSTICS dismissed = ROW_COUNT;
    IF p_photo IS NOT NULL THEN
      UPDATE photo SET staff_hidden_at = NULL WHERE id = p_photo;
    END IF;
    hidden := app.apply_moderation(p_profile, p_photo);
    RETURN jsonb_build_object('dismissed', dismissed, 'hidden', hidden);
  END
  $$;
--> statement-breakpoint

-- The shared steps change profiles without a role check of their own: only the functions above may call them.
REVOKE ALL ON FUNCTION app.suspend_profile_now(uuid, text, boolean), app.unsuspend_profile_now(uuid), app.own_profiles_of(text)
  FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.suspend_profile_now(uuid, text, boolean), app.unsuspend_profile_now(uuid), app.own_profiles_of(text)
  FROM fh_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.apply_moderation(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.apply_moderation(uuid, uuid) FROM fh_app;
