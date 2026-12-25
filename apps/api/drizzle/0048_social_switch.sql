ALTER TYPE "public"."disclosure_action" ADD VALUE 'viewed';--> statement-breakpoint
ALTER TABLE "profile" ADD COLUMN "show_social_links" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Social links follow the profile's own switch from now on (owner, 25 Dec 2026), which starts off for everyone: saying
-- yes to one person is not saying yes to all. What was shown until now stops, and the sharing log says so.
INSERT INTO disclosure_event (subject_profile_id, recipient_profile_id, connection_id, action, field_categories, policy_version)
  SELECT g.owner_profile_id, CASE WHEN c.profile_low = g.owner_profile_id THEN c.profile_high ELSE c.profile_low END, c.id,
         'revoked', shown.categories, 'sharing-v4'
  FROM share_grant g
  JOIN connection c ON c.id = g.connection_id AND c.ended_at IS NULL
  CROSS JOIN LATERAL (SELECT array_agg(DISTINCT pc.person::text || '_' || pc.kind::text) AS categories FROM private_contact pc
                      WHERE pc.profile_id = g.owner_profile_id AND pc.kind = 'social' AND pc.share_with_connections) AS shown
  WHERE g.category = 'social' AND g.status = 'granted' AND shown.categories IS NOT NULL;--> statement-breakpoint
DELETE FROM share_grant WHERE category = 'social';--> statement-breakpoint
ALTER TABLE "share_grant" ADD CONSTRAINT "share_grant_contact_only" CHECK ("share_grant"."category" = 'contact');
