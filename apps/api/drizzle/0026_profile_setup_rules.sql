-- Profile setup rules (owner, 20 Nov 2026; drizzle/0025 adds the column and frees the city).
--   D3: a member finishes the setup steps; the profile publishes by itself once the publisher's checks are done.
--   D4: one profile per account, the account's own or one it manages; it replaces the per-manager limit.

-- Profiles already live (or once live) finished their setup the old way.
UPDATE profile SET setup_completed_at = coalesce(first_published_at, created_at)
  WHERE status <> 'draft' OR first_published_at IS NOT NULL;
--> statement-breakpoint

-- As 0007, plus: members cannot finish a profile by inserting it, and cannot undo finishing it.
CREATE OR REPLACE FUNCTION app.profile_before_write() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      NEW.first_published_at := NULL;
      NEW.version := 1;
      IF current_user = 'fh_app' THEN
        NEW.candidate_confirmed_at := NULL;
        NEW.candidate_objection_at := NULL;
        NEW.moderation_hidden_at := NULL;
        NEW.setup_completed_at := NULL;
      END IF;
      RETURN NEW;
    END IF;
    IF current_user = 'fh_app'
       AND (NEW.id, NEW.management, NEW.created_by_user_id, NEW.candidate_user_id, NEW.created_at,
            NEW.candidate_confirmed_at, NEW.candidate_objection_at)
           IS DISTINCT FROM (OLD.id, OLD.management, OLD.created_by_user_id, OLD.candidate_user_id, OLD.created_at,
            OLD.candidate_confirmed_at, OLD.candidate_objection_at) THEN
      RAISE EXCEPTION 'profile ownership and consent fields are fixed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF current_user = 'fh_app' AND NOT app.is_staff()
       AND NEW.moderation_hidden_at IS DISTINCT FROM OLD.moderation_hidden_at THEN
      RAISE EXCEPTION 'only staff change moderation' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF current_user = 'fh_app' AND OLD.setup_completed_at IS NOT NULL
       AND NEW.setup_completed_at IS DISTINCT FROM OLD.setup_completed_at THEN
      RAISE EXCEPTION 'profile setup cannot be undone' USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.first_published_at := coalesce(OLD.first_published_at,
                                       CASE WHEN NEW.status = 'published' THEN now() END);
    NEW.version := OLD.version + 1;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint

-- ===== D4: one profile per account ================================================================================

-- Whether an account already runs a live profile other than `p_except`: as its candidate or as an active manager.
CREATE FUNCTION app.operates_other_profile(p_user text, p_except uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM profile p
      WHERE p.id IS DISTINCT FROM p_except AND p.status <> 'deleted'
        AND (p.candidate_user_id = p_user
             OR EXISTS (SELECT 1 FROM profile_manager m
                        WHERE m.profile_id = p.id AND m.manager_user_id = p_user AND m.revoked_at IS NULL)))
  $$;
--> statement-breakpoint
-- Checked on new rows only: accounts that already hold several profiles from before keep them.
CREATE FUNCTION app.enforce_one_profile() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    who text;
    this_profile uuid;
  BEGIN
    IF TG_TABLE_NAME = 'profile' THEN
      who := NEW.candidate_user_id;
      this_profile := NEW.id;
    ELSE
      IF NEW.revoked_at IS NOT NULL THEN RETURN NEW; END IF;
      who := NEW.manager_user_id;
      this_profile := NEW.profile_id;
    END IF;
    IF who IS NULL THEN RETURN NEW; END IF;
    PERFORM pg_advisory_xact_lock(hashtext('operator:' || who));
    IF app.operates_other_profile(who, this_profile) THEN
      RAISE EXCEPTION 'one_profile_per_account' USING ERRCODE = 'check_violation',
        DETAIL = 'This account already has a profile (its own or one it manages).';
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
DROP TRIGGER profile_manager_capacity ON profile_manager;
--> statement-breakpoint
DROP FUNCTION app.enforce_manager_capacity();
--> statement-breakpoint
CREATE TRIGGER profile_one_per_account BEFORE INSERT ON profile
  FOR EACH ROW EXECUTE FUNCTION app.enforce_one_profile();
--> statement-breakpoint
CREATE TRIGGER profile_manager_one_per_account BEFORE INSERT OR UPDATE OF revoked_at ON profile_manager
  FOR EACH ROW EXECUTE FUNCTION app.enforce_one_profile();
--> statement-breakpoint

-- As 0005, plus: an account that already runs another profile cannot become a candidate too (D4).
CREATE OR REPLACE FUNCTION app.invitation_accept(p_token_hash text, p_code_hash text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    inv invitation%ROWTYPE;
    me text := app.user_id();
    problem text;
    proven contact_kind;
  BEGIN
    IF me IS NULL THEN
      RETURN jsonb_build_object('status', 'unauthenticated');
    END IF;
    SELECT * INTO inv FROM invitation WHERE token_hash = p_token_hash FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'invalid');
    END IF;
    problem := app.invitation_check_code(inv, p_code_hash);
    IF problem IS NOT NULL THEN
      RETURN jsonb_build_object('status', problem);
    END IF;
    IF inv.issued_by_user_id = me
       OR EXISTS (SELECT 1 FROM profile_manager WHERE profile_id = inv.profile_id AND manager_user_id = me) THEN
      RETURN jsonb_build_object('status', 'is_manager');
    END IF;
    IF EXISTS (SELECT 1 FROM profile WHERE candidate_user_id = me AND status <> 'deleted') THEN
      RETURN jsonb_build_object('status', 'already_candidate');
    END IF;
    IF app.operates_other_profile(me, inv.profile_id) THEN
      RETURN jsonb_build_object('status', 'has_profile');
    END IF;
    PERFORM 1 FROM profile WHERE id = inv.profile_id AND management = 'manager' AND candidate_user_id IS NULL
      AND candidate_objection_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'invalid');
    END IF;
    UPDATE invitation SET consumed_at = now(), consumed_by_user_id = me, code_hash = NULL WHERE id = inv.id;
    UPDATE profile SET candidate_user_id = me, candidate_confirmed_at = now() WHERE id = inv.profile_id;
    proven := CASE WHEN inv.channel = 'email' THEN 'email'::contact_kind ELSE 'phone'::contact_kind END;
    UPDATE private_contact SET verified_at = now()
      WHERE profile_id = inv.profile_id AND person = 'candidate' AND kind = proven AND lower(value) = lower(inv.contact);
    IF NOT FOUND THEN
      INSERT INTO private_contact (profile_id, person, kind, value, verified_at)
        VALUES (inv.profile_id, 'candidate', proven, inv.contact, now());
    END IF;
    RETURN jsonb_build_object('status', 'accepted', 'profileId', inv.profile_id);
  END
  $$;
--> statement-breakpoint

-- ===== D3: a finished profile publishes once its publisher's checks are done ====================================

-- Publishes every finished draft whose publisher is `p_user` and that could be published by hand now: complete,
-- with a phone contact, not objected to or hidden, publisher verified. Every condition is in the WHERE, so a staff
-- approval or a phone check never fails because of a profile. Each one gets a "your profile is live" email.
CREATE FUNCTION app.publish_finished_profiles(p_user text) RETURNS integer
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
REVOKE EXECUTE ON FUNCTION app.publish_finished_profiles(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app.publish_finished_profiles(text) FROM fh_app;
--> statement-breakpoint
CREATE FUNCTION app.publish_waiting_for_document() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    PERFORM app.publish_finished_profiles(NEW.subject_user_id);
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER verification_case_publish_waiting AFTER UPDATE OF status ON verification_case
  FOR EACH ROW WHEN (NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved')
  EXECUTE FUNCTION app.publish_waiting_for_document();
--> statement-breakpoint
CREATE FUNCTION app.publish_waiting_for_phone() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    PERFORM app.publish_finished_profiles(NEW.id);
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER auth_user_phone_publish_waiting AFTER UPDATE OF phone_number_verified ON auth_user
  FOR EACH ROW WHEN (NEW.phone_number_verified IS TRUE AND OLD.phone_number_verified IS NOT TRUE)
  EXECUTE FUNCTION app.publish_waiting_for_phone();
