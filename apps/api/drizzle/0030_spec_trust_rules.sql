-- Trust & access (owner, 2 Dec 2026; spec-3). 0029 adds profile_manager.can_upload_photos and
-- verification_case.with_selfie.
--   D3: every identity check includes a selfie (the owner's switch of 5 Nov stays on for good).
--   D5: editing the profile and handling interests always stay with the manager; the candidate switches only photo
--       uploads.
--   Badges: Manager verified; Candidate consent verified (the candidate accepted and checked their phone); Candidate
--       verified and Candidate identity verified (phone, selfie and identity document approved). The profile's own
--       people also see each badge's state: earned, pending (sent, waiting) or not submitted.

-- ===== Selfie with every identity check ===========================================================================

UPDATE verification_case SET with_selfie = true WHERE selfie_key IS NOT NULL;
--> statement-breakpoint
-- A case knows it came with a selfie for good: the photo itself is deleted 90 days after the review.
CREATE FUNCTION app.verification_case_selfie() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    NEW.with_selfie := NEW.with_selfie OR NEW.selfie_key IS NOT NULL;
    IF TG_OP = 'UPDATE' AND OLD.with_selfie THEN
      NEW.with_selfie := true;
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER verification_case_selfie BEFORE INSERT OR UPDATE ON verification_case
  FOR EACH ROW EXECUTE FUNCTION app.verification_case_selfie();
--> statement-breakpoint
INSERT INTO operations_flag (key, enabled, reason)
  VALUES ('selfie_required', true, 'Owner, 2 Dec 2026: a selfie with every identity check')
  ON CONFLICT (key) DO UPDATE SET enabled = true, reason = EXCLUDED.reason, updated_at = now();
--> statement-breakpoint
-- The switch cannot be turned off any more, by anyone.
CREATE FUNCTION app.selfie_always_required() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF NEW.key = 'selfie_required' AND NOT NEW.enabled THEN
      RAISE EXCEPTION 'selfie_always_required' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER operations_flag_selfie BEFORE INSERT OR UPDATE ON operations_flag
  FOR EACH ROW EXECUTE FUNCTION app.selfie_always_required();
--> statement-breakpoint

-- ===== The manager's rights ==========================================================================================

UPDATE profile_manager SET can_edit = true, can_manage_interests = true, can_view_private_details = true
  WHERE NOT (can_edit AND can_manage_interests AND can_view_private_details);
--> statement-breakpoint
-- As 0003, plus: the core rights stay on, and only the candidate (or the owner) switches photo uploads.
CREATE OR REPLACE FUNCTION app.profile_manager_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF current_user <> 'fh_app' THEN RETURN NEW; END IF;
    IF (NEW.profile_id, NEW.manager_user_id, NEW.relationship, NEW.authority_declared_at, NEW.granted_at)
       IS DISTINCT FROM (OLD.profile_id, OLD.manager_user_id, OLD.relationship, OLD.authority_declared_at, OLD.granted_at) THEN
      RAISE EXCEPTION 'manager membership details are fixed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'a revoked manager cannot be restored' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT (NEW.can_edit AND NEW.can_manage_interests AND NEW.can_view_private_details) THEN
      RAISE EXCEPTION 'manager_core_rights_fixed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.can_upload_photos IS DISTINCT FROM OLD.can_upload_photos
       AND NOT (app.is_candidate_of(OLD.profile_id) OR app.is_owner()) THEN
      RAISE EXCEPTION 'only the candidate sets manager permissions' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
-- Adding, changing or removing photos: whoever edits the profile, except a manager the candidate has stopped.
CREATE FUNCTION app.can_change_photos(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT EXISTS (SELECT 1 FROM profile WHERE id = target AND management = 'self' AND candidate_user_id = app.user_id())
        OR EXISTS (SELECT 1 FROM profile_manager WHERE profile_id = target AND manager_user_id = app.user_id()
                   AND revoked_at IS NULL AND can_edit AND can_upload_photos)
  $$;
--> statement-breakpoint
DROP POLICY photo_insert ON photo;
--> statement-breakpoint
CREATE POLICY photo_insert ON photo FOR INSERT TO fh_app
  WITH CHECK (app.can_change_photos(profile_id) AND moderation_status = 'visible');
--> statement-breakpoint
DROP POLICY photo_update_operator ON photo;
--> statement-breakpoint
CREATE POLICY photo_update_operator ON photo FOR UPDATE TO fh_app
  USING (app.can_change_photos(profile_id) AND moderation_status = 'visible')
  WITH CHECK (app.can_change_photos(profile_id) AND moderation_status = 'visible');
--> statement-breakpoint
DROP POLICY photo_delete ON photo;
--> statement-breakpoint
CREATE POLICY photo_delete ON photo FOR DELETE TO fh_app
  USING (app.can_change_photos(profile_id));
--> statement-breakpoint
-- As 0005, plus the photo right.
CREATE OR REPLACE FUNCTION app.profile_people(target uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    WITH p AS (SELECT * FROM profile WHERE id = target AND app.operates_profile(id)),
    m AS (SELECT pm.*, u.name FROM profile_manager pm JOIN auth_user u ON u.id = pm.manager_user_id
          WHERE pm.profile_id = target AND pm.revoked_at IS NULL),
    publisher AS (SELECT u.* FROM auth_user u
                  WHERE u.id = coalesce((SELECT manager_user_id FROM m), (SELECT candidate_user_id FROM p)))
    SELECT jsonb_build_object(
      'manager', (SELECT jsonb_build_object('name', name, 'relationship', relationship, 'canEdit', can_edit,
                    'canManageInterests', can_manage_interests, 'canViewPrivateDetails', can_view_private_details,
                    'canUploadPhotos', can_upload_photos, 'since', granted_at) FROM m),
      'candidateJoined', (SELECT candidate_user_id IS NOT NULL FROM p),
      'publisher', (SELECT jsonb_build_object(
                      'isMe', pu.id = app.user_id(),
                      'phoneVerified', coalesce(pu.phone_number_verified, false),
                      'documentStatus', CASE WHEN pu.id = app.user_id() THEN coalesce(
                        (SELECT vc.status::text FROM verification_case vc WHERE vc.subject_user_id = pu.id
                         ORDER BY (vc.status = 'approved') DESC, vc.submitted_at DESC LIMIT 1), 'none') END)
                    FROM publisher pu))
    FROM p
  $$;
--> statement-breakpoint

-- ===== Badges =========================================================================================================

-- One person's checks: earned (phone verified and a document approved, with a selfie when p_selfie), pending (a
-- document waiting for review), or not submitted. Internal: it names accounts.
CREATE FUNCTION app.identity_check_state(p_user text, p_selfie boolean) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT CASE
      WHEN p_user IS NULL THEN 'not_submitted'
      WHEN EXISTS (SELECT 1 FROM auth_user u WHERE u.id = p_user AND u.phone_number_verified IS TRUE)
       AND EXISTS (SELECT 1 FROM verification_case vc WHERE vc.subject_user_id = p_user AND vc.status = 'approved'
                     AND (vc.with_selfie OR NOT p_selfie)) THEN 'earned'
      WHEN EXISTS (SELECT 1 FROM verification_case vc WHERE vc.subject_user_id = p_user AND vc.status = 'pending')
        THEN 'pending'
      ELSE 'not_submitted'
    END
  $$;
--> statement-breakpoint
DROP FUNCTION app.member_cards(uuid[]);
--> statement-breakpoint
DROP FUNCTION app.profile_badges(uuid);
--> statement-breakpoint
-- The four badges of any profile the actor may see. `states` (earned, pending, not_submitted, not_applicable) only for
-- the profile's own people; others see earned badges only.
CREATE FUNCTION app.profile_badges(target uuid)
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
        CASE WHEN p.management = 'self' THEN 'not_applicable' ELSE app.identity_check_state(p.mgr, false) END AS manager,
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
--> statement-breakpoint
-- As 0007, with the four badges: the manager's relationship (never who the manager is) and earned badges only.
CREATE FUNCTION app.member_cards(ids uuid[])
  RETURNS TABLE (profile_id uuid, manager_relationship manager_relationship, manager_verified boolean,
                 candidate_consent_verified boolean, candidate_verified boolean, candidate_identity_verified boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT p.id, pm.relationship, b.manager_verified, b.candidate_consent_verified, b.candidate_verified,
           b.candidate_identity_verified
    FROM profile p
    LEFT JOIN profile_manager pm ON pm.profile_id = p.id AND pm.revoked_at IS NULL
    CROSS JOIN LATERAL app.profile_badges(p.id) AS b
    WHERE p.id = ANY(ids)
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.profile_badges(uuid), app.member_cards(uuid[]), app.can_change_photos(uuid),
  app.identity_check_state(text, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.profile_badges(uuid), app.member_cards(uuid[]), app.can_change_photos(uuid) TO fh_app;
