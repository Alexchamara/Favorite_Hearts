-- Blocked accounts with how old they are and where they live (owner's review notes, 7 Dec 2026): the blocking
-- profile's own list also returns the blocked profile's birth date (the API turns it into an age and never sends the
-- date), city, region and country. The return type changes, so the function is dropped and created again.
DROP FUNCTION app.blocked_profiles(uuid);
--> statement-breakpoint
-- The blocking profile's own list leaves out profiles that were deleted since (the block itself is kept).
CREATE FUNCTION app.blocked_profiles(p_blocker uuid)
  RETURNS TABLE (block_id uuid, profile_id uuid, display_name text, blocked_at timestamptz, birth_date text, city text,
                 region text, country_code text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
    SELECT b.id, b.blocked_profile_id, p.display_name, b.created_at, p.birth_date::text, p.city, p.region, p.country_code::text
    FROM block b LEFT JOIN profile p ON p.id = b.blocked_profile_id
    WHERE b.blocker_profile_id = p_blocker AND b.revoked_at IS NULL AND app.operates_profile(p_blocker)
      AND p.status IS DISTINCT FROM 'deleted'
    ORDER BY b.created_at DESC
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.blocked_profiles(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.blocked_profiles(uuid) TO fh_app;
