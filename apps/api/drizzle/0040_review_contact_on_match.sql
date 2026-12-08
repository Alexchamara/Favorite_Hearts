-- Contact details shared on a match (decision D-R1, owner's review notes, 7 Dec 2026). Replaces spec-8's D4 for the
-- "contact" category only: as soon as two members accept each other, each side's phones and emails (those it shares
-- with connections) are granted to the other, and the connection's disclosure log says so. Social handles keep the
-- ask-and-allow permission of 0038. Either side can still stop sharing its contact details (app.decide_share,
-- 'withdrawn'), and the other can ask again. Connections made before this keep what they have. Contacts are still seen
-- only while the viewer's plan is active (O03).
CREATE FUNCTION app.grant_contact_on_connection() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
  AS $$
  BEGIN
    INSERT INTO share_grant (connection_id, owner_profile_id, category, status, decided_at)
      VALUES (NEW.id, NEW.profile_low, 'contact', 'granted', now()), (NEW.id, NEW.profile_high, 'contact', 'granted', now())
      ON CONFLICT (connection_id, owner_profile_id, category) DO NOTHING;
    RETURN NULL;
  END
  $$;
--> statement-breakpoint
-- An AFTER row trigger runs before app.accept_interest goes on to app.log_disclosure, so the log of the match already
-- lists the contacts it shares.
CREATE TRIGGER connection_grant_contact AFTER INSERT ON connection
  FOR EACH ROW EXECUTE FUNCTION app.grant_contact_on_connection();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.grant_contact_on_connection() FROM PUBLIC;
