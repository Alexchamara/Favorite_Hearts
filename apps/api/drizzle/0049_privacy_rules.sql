-- Pricing v1.1, phase pr-4 (docs/PRICING-V1.1-PLAN.md; owner, 24 and 25 Dec 2026).
--   A profile without a plan learns how many interests are waiting and nothing else about them.
--   Every viewing of a connection's contact details or unblurred gallery is logged.
--   Social links have one switch on the profile, for every mutual connection, now and later. Contact details keep their
--   own permission for each connection (0038, 0040).

-- ===== Received interests without a plan: a number ===================================================================

DROP FUNCTION app.received_interest_previews(uuid);
--> statement-breakpoint
-- The interest table hides the rows from a receiver without a plan (0003), so this number is all there is to read.
CREATE FUNCTION app.received_interest_count(receiver uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT count(*)::integer FROM interest i
    WHERE i.receiver_profile_id = receiver AND i.status = 'pending'
      AND app.operates_profile(receiver) AND NOT app.is_blocked(i.sender_profile_id, receiver)
  $$;
--> statement-breakpoint

-- ===== Social links: one switch =======================================================================================

-- As 0038, except that social links follow the owner's switch. app.can_view_contact (who sees them), the match's log and
-- the log of a changed contact all ask this function, so the switch works at once for old and new connections, and only
-- through a connection both sides accepted.
CREATE OR REPLACE FUNCTION app.share_granted(conn uuid, owner uuid, cat share_category) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT CASE WHEN cat = 'social'
      THEN EXISTS (SELECT 1 FROM profile WHERE id = owner AND show_social_links)
      ELSE EXISTS (SELECT 1 FROM share_grant WHERE connection_id = conn AND owner_profile_id = owner AND category = cat
                   AND status = 'granted') END
  $$;
--> statement-breakpoint
-- A social link has no switch of its own any more.
CREATE FUNCTION app.private_contact_social_shared() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF NEW.kind = 'social' THEN
      NEW.share_with_connections := true;
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER private_contact_social_shared BEFORE INSERT OR UPDATE ON private_contact
  FOR EACH ROW EXECUTE FUNCTION app.private_contact_social_shared();
--> statement-breakpoint
UPDATE private_contact SET share_with_connections = true WHERE kind = 'social' AND NOT share_with_connections;
--> statement-breakpoint
-- The switch changes only through the function below, and a deleted profile's empty shell has it off.
CREATE FUNCTION app.profile_social_switch_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF NEW.status = 'deleted' THEN
      NEW.show_social_links := false;
    END IF;
    IF current_user = 'fh_app'
       AND NEW.show_social_links IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.show_social_links ELSE false END) THEN
      RAISE EXCEPTION 'the social links switch has its own function' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER profile_social_switch_guard BEFORE INSERT OR UPDATE ON profile
  FOR EACH ROW EXECUTE FUNCTION app.profile_social_switch_guard();
--> statement-breakpoint
-- "Show my social media links to mutual connections": the candidate once joined, otherwise the manager, as for contact
-- details. Each change is logged once for the profile, and once for each connection that gains or loses links by it.
CREATE FUNCTION app.set_social_links_shown(p_profile uuid, p_show boolean) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    act disclosure_action := CASE WHEN p_show THEN 'shared' ELSE 'revoked' END;
    cats text[];
  BEGIN
    IF p_show IS NULL OR NOT app.can_grant_share(p_profile) THEN
      RAISE EXCEPTION 'share_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- A match being made at the same moment waits, so its log and this one agree.
    PERFORM app.lock_profiles(p_profile);
    UPDATE profile SET show_social_links = p_show WHERE id = p_profile AND show_social_links <> p_show;
    IF NOT FOUND THEN
      RETURN p_show;
    END IF;
    INSERT INTO disclosure_event (subject_profile_id, actor_user_id, action, field_categories, policy_version)
      VALUES (p_profile, app.user_id(), act, ARRAY['social_links_switch'], 'sharing-v4');
    SELECT array_agg(DISTINCT person::text || '_' || kind::text) INTO cats FROM private_contact
      WHERE profile_id = p_profile AND kind = 'social';
    IF cats IS NOT NULL THEN
      INSERT INTO disclosure_event (subject_profile_id, recipient_profile_id, connection_id, actor_user_id, action,
                                    field_categories, policy_version)
        SELECT p_profile, CASE WHEN c.profile_low = p_profile THEN c.profile_high ELSE c.profile_low END, c.id, app.user_id(),
               act, cats, 'sharing-v4'
        FROM connection c WHERE c.ended_at IS NULL AND p_profile IN (c.profile_low, c.profile_high);
    END IF;
    RETURN p_show;
  END
  $$;
--> statement-breakpoint
-- Emails about a social request that nobody can answer any more.
DELETE FROM notification_outbox
  WHERE template = 'share_requested' AND payload->>'category' = 'social' AND status IN ('queued', 'failed');
--> statement-breakpoint

-- ===== The log of viewings ============================================================================================

-- Called when a member opens a profile, in the same transaction that reads its private details: who looked (the profile
-- and the account), at whom, through which connection, at what kinds of detail and when; never the details. Nothing is
-- logged when nothing private is shown. The app reloads an open page by itself, so the same viewing repeated within five
-- minutes is one viewing.
CREATE FUNCTION app.log_private_view(target uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    v record;
    cats text[];
  BEGIN
    IF NOT app.can_view_private(target) THEN
      RETURN;
    END IF;
    FOR v IN
      SELECT pv.id AS viewer, c.id AS conn, i.share_consent_version AS policy
      FROM app.private_viewing_profiles() AS pv(id)
      JOIN connection c ON c.ended_at IS NULL
        AND c.profile_low = least(pv.id, target) AND c.profile_high = greatest(pv.id, target)
      JOIN interest i ON i.id = c.interest_id
      WHERE app.has_active_entitlement(pv.id)
    LOOP
      SELECT array_agg(DISTINCT category ORDER BY category) INTO cats FROM (
        SELECT person::text || '_' || kind::text FROM private_contact
          WHERE profile_id = target AND share_with_connections AND app.share_granted(v.conn, target, app.share_category_of(kind))
        UNION ALL
        -- A cover the member shows to everyone is not a private photo.
        SELECT 'gallery' FROM photo ph JOIN profile p ON p.id = ph.profile_id
          WHERE ph.profile_id = target AND ph.moderation_status = 'visible' AND NOT (ph.is_cover AND p.cover_public)
      ) AS shown(category);
      IF cats IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM disclosure_event e
        WHERE e.subject_profile_id = target AND e.connection_id = v.conn AND e.recipient_profile_id = v.viewer
          AND e.actor_user_id = app.user_id() AND e.action = 'viewed' AND e.field_categories = cats
          AND e.created_at > now() - interval '5 minutes'
      ) THEN
        INSERT INTO disclosure_event (subject_profile_id, recipient_profile_id, connection_id, actor_user_id, action,
                                      field_categories, policy_version)
          VALUES (target, v.viewer, v.conn, app.user_id(), 'viewed', cats, v.policy);
      END IF;
    END LOOP;
  END
  $$;
--> statement-breakpoint
-- Viewings are for the owner's checks: a member is not told who looked and when. (Compared as text: a value added to the
-- type cannot be used in the same transaction.)
DROP POLICY disclosure_event_select ON disclosure_event;
--> statement-breakpoint
CREATE POLICY disclosure_event_select ON disclosure_event FOR SELECT TO fh_app
  USING ((action::text <> 'viewed' AND app.operates_profile(subject_profile_id)) OR app.is_owner());
--> statement-breakpoint

-- ===== Who may call these =============================================================================================

REVOKE ALL ON FUNCTION app.received_interest_count(uuid), app.private_contact_social_shared(), app.profile_social_switch_guard(),
  app.set_social_links_shown(uuid, boolean), app.log_private_view(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.received_interest_count(uuid), app.set_social_links_shown(uuid, boolean),
  app.log_private_view(uuid) TO fh_app;
