-- Discover (owner, 2 Dec 2026; spec-6). 0035 adds member_account.last_active_at.
--   Featured profiles in a carousel at the top; then boosted profiles; then standard ones. Cards say "Online" (used
--   in the last 5 minutes), "Newly joined" (first published in the last 7 days) or "Recently active" (the last 7
--   days); never the time itself. "Show only selfie verified profiles" means the Candidate verified badge.

-- The member was here: kept to 5 minutes, so a busy member writes at most once every 5 minutes.
CREATE FUNCTION app.touch_activity() RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    UPDATE member_account SET last_active_at = now()
    WHERE user_id = app.user_id() AND (last_active_at IS NULL OR last_active_at < now() - interval '5 minutes')
  $$;
--> statement-breakpoint
-- How lately a profile's people (its candidate, or its active manager) used the app, as a word, never a time.
CREATE FUNCTION app.profile_activity(p_profile uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    WITH p AS (SELECT * FROM profile WHERE id = p_profile),
    seen AS (
      SELECT max(ma.last_active_at) AS at FROM member_account ma
      WHERE ma.user_id IN (
        SELECT candidate_user_id FROM p
        UNION SELECT manager_user_id FROM profile_manager WHERE profile_id = p_profile AND revoked_at IS NULL)
    )
    SELECT CASE
      WHEN (SELECT at FROM seen) >= now() - interval '6 minutes' THEN 'online'
      WHEN (SELECT first_published_at FROM p) >= now() - interval '7 days' THEN 'new'
      WHEN (SELECT at FROM seen) >= now() - interval '7 days' THEN 'recent'
    END
  $$;
--> statement-breakpoint
-- A Boost running now (for Discover's order: boosted before standard).
CREATE FUNCTION app.is_boosted(p_profile uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$ SELECT (app.live_promotion(p_profile, 'boost')).id IS NOT NULL $$;
--> statement-breakpoint
-- The profiles featured now, newest first (Discover's carousel reads them under row-level security).
CREATE FUNCTION app.featured_profiles() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT profile_id FROM profile_promotion
    WHERE kind = 'featured' AND ended_at IS NULL AND starts_at <= now() AND ends_at > now()
    GROUP BY profile_id ORDER BY max(starts_at) DESC LIMIT 24
  $$;
--> statement-breakpoint
-- The Candidate verified badge (phone, selfie and identity document approved), for the "selfie verified" filter.
CREATE FUNCTION app.selfie_verified(p_profile uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT app.identity_check_state((SELECT candidate_user_id FROM profile WHERE id = p_profile), true) = 'earned'
  $$;
--> statement-breakpoint
DROP FUNCTION app.member_cards(uuid[]);
--> statement-breakpoint
-- As 0030, plus the card's tier (featured, boosted or standard) and how lately its people were here.
CREATE FUNCTION app.member_cards(ids uuid[])
  RETURNS TABLE (profile_id uuid, manager_relationship manager_relationship, manager_verified boolean,
                 candidate_consent_verified boolean, candidate_verified boolean, candidate_identity_verified boolean,
                 tier text, activity text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT p.id, pm.relationship, b.manager_verified, b.candidate_consent_verified, b.candidate_verified,
           b.candidate_identity_verified, app.profile_tier(p.id), app.profile_activity(p.id)
    FROM profile p
    LEFT JOIN profile_manager pm ON pm.profile_id = p.id AND pm.revoked_at IS NULL
    CROSS JOIN LATERAL app.profile_badges(p.id) AS b
    WHERE p.id = ANY(ids)
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.touch_activity(), app.profile_activity(uuid), app.is_boosted(uuid), app.featured_profiles(),
  app.selfie_verified(uuid), app.member_cards(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.touch_activity(), app.is_boosted(uuid), app.featured_profiles(), app.selfie_verified(uuid),
  app.member_cards(uuid[]) TO fh_app;
