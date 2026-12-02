-- Privacy & safety (owner, 2 Dec 2026; spec-2). 0027 adds profile.open_to_horoscope.
--   "Your reports": a member sees the reports filed from a profile they operate, with only "received" or "reviewed",
--   never the outcome (routes/reports.ts: the reporter never learns whether a report hid anything).
--   One "Delete account": there is no separate profile deletion any more (D6), so app.delete_profile goes. Deleting
--   the account still hands a joined candidate's profile to them (app.delete_account, 0011).

-- As 0011, plus: the horoscope switch is cleared with the rest of the profile.
CREATE OR REPLACE FUNCTION app.erase_profile(target uuid, reason text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    photos integer;
    contacts integer;
    requests integer;
    connections integer;
    payments integer;
    forfeited boolean := false;
  BEGIN
    PERFORM 1 FROM profile WHERE id = target AND status <> 'deleted' FOR UPDATE;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    PERFORM app.lock_profiles(target);
    IF app.has_active_entitlement(target) THEN
      INSERT INTO entitlement_event (profile_id, kind, actor_user_id, reason) VALUES (target, 'forfeit', app.user_id(), reason);
      forfeited := true;
    END IF;
    UPDATE payment_submission SET status = 'cancelled', updated_at = now()
      WHERE profile_id = target AND status = 'awaiting_proof';
    GET DIAGNOSTICS payments = ROW_COUNT;
    SELECT count(*) INTO connections FROM connection WHERE ended_at IS NULL AND target IN (profile_low, profile_high);
    -- Requests and connections go before the contacts, so removing the contacts logs no "revoked" sharing.
    DELETE FROM disclosure_event WHERE subject_profile_id = target OR recipient_profile_id = target;
    DELETE FROM interest WHERE sender_profile_id = target OR receiver_profile_id = target;
    GET DIAGNOSTICS requests = ROW_COUNT;
    DELETE FROM shortlist WHERE owner_profile_id = target OR target_profile_id = target;
    DELETE FROM quota_ledger WHERE profile_id = target;
    DELETE FROM private_contact WHERE profile_id = target;
    GET DIAGNOSTICS contacts = ROW_COUNT;
    INSERT INTO storage_deletion (bucket, object_key)
      SELECT 'derived', ph.blurred_key FROM photo ph WHERE ph.profile_id = target
      UNION
      SELECT 'private', o.object_key FROM photo_original o JOIN photo ph ON ph.id = o.photo_id WHERE ph.profile_id = target
      ON CONFLICT DO NOTHING;
    DELETE FROM photo WHERE profile_id = target;
    GET DIAGNOSTICS photos = ROW_COUNT;
    DELETE FROM invitation WHERE profile_id = target;
    DELETE FROM profile_manager WHERE profile_id = target;
    UPDATE verification_case SET profile_id = NULL WHERE profile_id = target;
    DELETE FROM notification_outbox WHERE status IN ('queued', 'failed') AND payload->>'profileId' = target::text;
    UPDATE profile
      SET status = 'deleted', deleted_at = now(), candidate_user_id = NULL, created_by_user_id = NULL,
          display_name = NULL, gender = NULL, birth_date = NULL, country_code = NULL, region = NULL, city = NULL,
          occupation = NULL, education = NULL, height_cm = NULL, marital_status = NULL, religion = DEFAULT,
          languages = DEFAULT, mother_tongue = NULL, bio = NULL, family_story = NULL, "values" = DEFAULT,
          hobbies = DEFAULT, timeline = DEFAULT, relocation = DEFAULT, mother_name = NULL, mother_occupation = NULL,
          father_name = NULL, father_occupation = NULL, sisters = DEFAULT, brothers = DEFAULT, income_range = DEFAULT,
          caste = NULL, caste_consented_at = NULL, community_openness = NULL, diet = NULL, smoking = NULL,
          drinking = NULL, children_plan = NULL, family_involvement = NULL, horoscope_importance = DEFAULT, open_to_horoscope = false,
          cover_public = false, adult_declared_at = NULL, candidate_confirmed_at = NULL, candidate_objection_at = NULL,
          updated_at = now()
      WHERE id = target;
    RETURN jsonb_build_object('photos', photos, 'contacts', contacts, 'requests', requests,
                              'connectionsEnded', connections, 'paymentsCancelled', payments, 'planForfeited', forfeited);
  END
  $$;
--> statement-breakpoint
DROP FUNCTION app.delete_profile(uuid);
--> statement-breakpoint
-- The reports filed from p_reporter, newest first. The reported member's name is shown while their profile exists;
-- a deleted one shows no name. Staff notes, the reviewer and the decision stay with staff.
CREATE FUNCTION app.my_reports(p_reporter uuid)
  RETURNS TABLE (report_id uuid, profile_id uuid, display_name text, category report_category, photo boolean,
                 reviewed boolean, reported_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT r.id, r.target_profile_id,
           CASE WHEN p.status IS DISTINCT FROM 'deleted' THEN p.display_name END,
           r.category, r.target_photo_id IS NOT NULL, r.status <> 'open', r.created_at
    FROM report r LEFT JOIN profile p ON p.id = r.target_profile_id
    WHERE r.reporter_profile_id = p_reporter AND app.operates_profile(p_reporter)
    ORDER BY r.created_at DESC
    LIMIT 200
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.my_reports(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.my_reports(uuid) TO fh_app;
--> statement-breakpoint
-- CREATE OR REPLACE keeps erase_profile's grants (closed to members since 0011); say so again in case of doubt.
REVOKE EXECUTE ON FUNCTION app.erase_profile(uuid, text) FROM PUBLIC, fh_app;
