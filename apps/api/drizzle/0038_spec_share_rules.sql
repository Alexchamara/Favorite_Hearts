-- Contact details and social handles after a match (owner, 2 Dec 2026; spec-8). 0037 adds share_grant.
--   D4: nothing is shared when two members match. Each side asks for the other's "contact" (phones and emails) and
--   "social" (social handles) separately; the profile's candidate (or, before the candidate joins, its manager) grants
--   or declines each, and can withdraw it later. Photos and parents' names follow the connection as before. Every
--   grant and withdrawal is logged in disclosure_event. Connections made before this keep sharing both.

-- Connections made before 2 Dec 2026 keep what they had: both categories, both ways.
INSERT INTO share_grant (connection_id, owner_profile_id, category, status, decided_at)
  SELECT c.id, side.owner, cat.category, 'granted', now()
  FROM connection c
  CROSS JOIN LATERAL (VALUES (c.profile_low), (c.profile_high)) AS side(owner)
  CROSS JOIN (VALUES ('contact'::share_category), ('social'::share_category)) AS cat(category)
  WHERE c.ended_at IS NULL
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE share_grant ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON share_grant TO fh_app;
--> statement-breakpoint
-- Both sides of the connection (and staff) read its grants; the functions below write them.
CREATE POLICY share_grant_select ON share_grant FOR SELECT TO fh_app
  USING (app.is_staff() OR EXISTS (SELECT 1 FROM connection c WHERE c.id = connection_id
                                     AND (app.operates_profile(c.profile_low) OR app.operates_profile(c.profile_high))));
--> statement-breakpoint

-- Which permission a contact belongs to.
CREATE FUNCTION app.share_category_of(p_kind contact_kind) RETURNS share_category
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT CASE WHEN p_kind = 'social' THEN 'social'::share_category ELSE 'contact'::share_category END $$;
--> statement-breakpoint
-- A connection's grant of `owner`'s details in one category.
CREATE FUNCTION app.share_granted(conn uuid, owner uuid, cat share_category) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT EXISTS (SELECT 1 FROM share_grant WHERE connection_id = conn AND owner_profile_id = owner AND category = cat
                   AND status = 'granted')
  $$;
--> statement-breakpoint
-- As app.can_view_private (0007), for one kind of contact: the connection must also have that category granted.
CREATE FUNCTION app.can_view_contact(target uuid, p_kind contact_kind) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT app.can_view_private(target) AND EXISTS (
      SELECT 1 FROM app.private_viewing_profiles() AS v(id)
      JOIN connection c ON c.ended_at IS NULL
        AND c.profile_low = least(v.id, target) AND c.profile_high = greatest(v.id, target)
      WHERE app.share_granted(c.id, target, app.share_category_of(p_kind)))
  $$;
--> statement-breakpoint
DROP POLICY private_contact_select ON private_contact;
--> statement-breakpoint
CREATE POLICY private_contact_select ON private_contact FOR SELECT TO fh_app
  USING (app.operates_profile(profile_id) OR (share_with_connections AND app.can_view_contact(profile_id, kind)));
--> statement-breakpoint

-- ===== The disclosure log ===============================================================================================

-- What `subject` shares with the other side of `conn`, as categories: its gallery and parents' names (with the
-- connection), and each shared contact whose category that connection has granted.
CREATE FUNCTION app.shared_categories_for(subject uuid, conn uuid) RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT coalesce(array_agg(DISTINCT category ORDER BY category), '{}') FROM (
      SELECT person::text || '_' || kind::text FROM private_contact
        WHERE profile_id = subject AND share_with_connections AND app.share_granted(conn, subject, app.share_category_of(kind))
      UNION ALL SELECT 'gallery' FROM photo WHERE profile_id = subject AND moderation_status = 'visible'
      UNION ALL SELECT 'family_names' FROM profile WHERE id = subject AND (mother_name IS NOT NULL OR father_name IS NOT NULL)
    ) AS shared(category)
  $$;
--> statement-breakpoint
-- As 0007, with what each connection really shares.
CREATE OR REPLACE FUNCTION app.log_disclosure(conn uuid, act disclosure_action) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    INSERT INTO disclosure_event (subject_profile_id, recipient_profile_id, connection_id, actor_user_id, action,
                                  field_categories, policy_version)
    SELECT pair.subject, pair.recipient, c.id, app.user_id(), act, app.shared_categories_for(pair.subject, c.id),
           i.share_consent_version
    FROM connection c
    JOIN interest i ON i.id = c.interest_id
    CROSS JOIN LATERAL (VALUES (c.profile_low, c.profile_high), (c.profile_high, c.profile_low)) AS pair(subject, recipient)
    WHERE c.id = conn
  $$;
--> statement-breakpoint
-- As 0007: a contact added, changed, shared or unshared is logged, now only for connections granted its category.
CREATE OR REPLACE FUNCTION app.private_contact_disclosure() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    subject uuid;
    category text;
    cat share_category;
    act disclosure_action;
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NOT NEW.share_with_connections THEN RETURN NULL; END IF;
      subject := NEW.profile_id;
      category := NEW.person::text || '_' || NEW.kind::text;
      cat := app.share_category_of(NEW.kind);
      act := 'shared';
    ELSIF TG_OP = 'DELETE' THEN
      IF NOT OLD.share_with_connections THEN RETURN NULL; END IF;
      subject := OLD.profile_id;
      category := OLD.person::text || '_' || OLD.kind::text;
      cat := app.share_category_of(OLD.kind);
      act := 'revoked';
    ELSE
      IF NEW.share_with_connections = OLD.share_with_connections
         AND (NOT NEW.share_with_connections OR NEW.value = OLD.value) THEN
        RETURN NULL;
      END IF;
      subject := NEW.profile_id;
      category := NEW.person::text || '_' || NEW.kind::text;
      cat := app.share_category_of(NEW.kind);
      act := CASE WHEN NEW.share_with_connections THEN 'shared' ELSE 'revoked' END;
    END IF;
    INSERT INTO disclosure_event (subject_profile_id, recipient_profile_id, connection_id, actor_user_id, action,
                                  field_categories, policy_version)
    SELECT subject, CASE WHEN c.profile_low = subject THEN c.profile_high ELSE c.profile_low END, c.id, app.user_id(),
           act, ARRAY[category], i.share_consent_version
    FROM connection c JOIN interest i ON i.id = c.interest_id
    WHERE c.ended_at IS NULL AND (c.profile_low = subject OR c.profile_high = subject)
      AND app.share_granted(c.id, subject, cat);
    RETURN NULL;
  END
  $$;
--> statement-breakpoint

-- ===== Asking, granting and withdrawing ===============================================================================

-- Who decides on a profile's details: its candidate once joined (or a self-managed member), otherwise its manager.
CREATE FUNCTION app.can_grant_share(owner uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT EXISTS (SELECT 1 FROM profile p WHERE p.id = owner AND p.status <> 'deleted' AND (
      p.candidate_user_id = app.user_id()
      OR (p.candidate_user_id IS NULL AND EXISTS (SELECT 1 FROM profile_manager m WHERE m.profile_id = owner
            AND m.manager_user_id = app.user_id() AND m.revoked_at IS NULL))))
  $$;
--> statement-breakpoint
-- The side of `conn` the actor acts for (managing its requests), or NULL.
CREATE FUNCTION app.my_side(conn uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT side FROM connection c CROSS JOIN LATERAL (VALUES (c.profile_low), (c.profile_high)) AS s(side)
    WHERE c.id = conn AND c.ended_at IS NULL AND (app.can_manage_interests(side) OR app.can_grant_share(side))
    LIMIT 1
  $$;
--> statement-breakpoint
-- Asking the other side for one category. Asking again after a decline or a withdrawal waits the request cooldown.
CREATE FUNCTION app.request_share(conn uuid, cat share_category) RETURNS share_status
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    mine uuid := app.my_side(conn);
    owner uuid;
    g share_grant%ROWTYPE;
    decider text;
  BEGIN
    IF mine IS NULL OR NOT app.can_manage_interests(mine) THEN
      RAISE EXCEPTION 'share_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT CASE WHEN profile_low = mine THEN profile_high ELSE profile_low END INTO owner FROM connection WHERE id = conn;
    SELECT * INTO g FROM share_grant WHERE connection_id = conn AND owner_profile_id = owner AND category = cat FOR UPDATE;
    IF FOUND AND g.status IN ('requested', 'granted') THEN
      RETURN g.status;
    END IF;
    IF FOUND AND g.decided_at > now() - make_interval(days => app.setting_int('request_cooldown_days', 7)) THEN
      RAISE EXCEPTION 'share_asked_recently' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO share_grant (connection_id, owner_profile_id, category, status, requested_at, requested_by_user_id)
      VALUES (conn, owner, cat, 'requested', now(), app.user_id())
      ON CONFLICT (connection_id, owner_profile_id, category) DO UPDATE
        SET status = 'requested', requested_at = now(), requested_by_user_id = app.user_id(), decided_at = NULL,
            decided_by_user_id = NULL;
    SELECT coalesce(p.candidate_user_id, m.manager_user_id) INTO decider
      FROM profile p LEFT JOIN profile_manager m ON m.profile_id = p.id AND m.revoked_at IS NULL WHERE p.id = owner;
    IF decider IS NOT NULL THEN
    PERFORM app.notify(decider, 'share.requested:' || conn || ':' || owner || ':' || cat || ':' || extract(epoch FROM now())::bigint,
      'share_requested',
      jsonb_build_object('profileName', (SELECT display_name FROM profile WHERE id = owner), 'category', cat));
    END IF;
    RETURN 'requested';
  END
  $$;
--> statement-breakpoint
-- Granting or declining one category of the actor's own details (with or without a request), or withdrawing a grant.
-- A grant or a withdrawal is logged with exactly what that category shares.
CREATE FUNCTION app.decide_share(conn uuid, cat share_category, decision share_status) RETURNS share_status
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  DECLARE
    owner uuid := app.my_side(conn);
    other uuid;
    g share_grant%ROWTYPE;
    cats text[];
  BEGIN
    IF owner IS NULL OR NOT app.can_grant_share(owner) OR decision NOT IN ('granted', 'declined', 'withdrawn') THEN
      RAISE EXCEPTION 'share_not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT CASE WHEN profile_low = owner THEN profile_high ELSE profile_low END INTO other FROM connection WHERE id = conn;
    SELECT * INTO g FROM share_grant WHERE connection_id = conn AND owner_profile_id = owner AND category = cat FOR UPDATE;
    IF decision = 'declined' AND (NOT FOUND OR g.status <> 'requested') THEN
      RAISE EXCEPTION 'share_not_requested' USING ERRCODE = 'check_violation';
    END IF;
    IF decision = 'withdrawn' AND (NOT FOUND OR g.status <> 'granted') THEN
      RAISE EXCEPTION 'share_not_granted' USING ERRCODE = 'check_violation';
    END IF;
    IF FOUND AND g.status = decision THEN
      RETURN decision;
    END IF;
    INSERT INTO share_grant (connection_id, owner_profile_id, category, status, decided_at, decided_by_user_id)
      VALUES (conn, owner, cat, decision, now(), app.user_id())
      ON CONFLICT (connection_id, owner_profile_id, category) DO UPDATE
        SET status = decision, decided_at = now(), decided_by_user_id = app.user_id();
    IF decision IN ('granted', 'withdrawn') THEN
      SELECT coalesce(array_agg(DISTINCT person::text || '_' || kind::text), '{}') INTO cats FROM private_contact
        WHERE profile_id = owner AND share_with_connections AND app.share_category_of(kind) = cat;
      INSERT INTO disclosure_event (subject_profile_id, recipient_profile_id, connection_id, actor_user_id, action,
                                    field_categories, policy_version)
        SELECT owner, other, conn, app.user_id(),
               (CASE WHEN decision = 'granted' THEN 'shared' ELSE 'revoked' END)::disclosure_action, cats, 'sharing-v2'
        WHERE cardinality(cats) > 0;
    END IF;
    RETURN decision;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.share_granted(uuid, uuid, share_category), app.can_view_contact(uuid, contact_kind),
  app.shared_categories_for(uuid, uuid), app.can_grant_share(uuid), app.my_side(uuid),
  app.request_share(uuid, share_category), app.decide_share(uuid, share_category, share_status) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.can_view_contact(uuid, contact_kind), app.can_grant_share(uuid), app.my_side(uuid),
  app.request_share(uuid, share_category), app.decide_share(uuid, share_category, share_status) TO fh_app;
