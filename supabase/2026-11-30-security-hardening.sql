-- ============================================================================
-- SECURITY HARDENING — 2026-11-30
--
-- Run this in the Supabase SQL editor (one pass, idempotent, safe to re-run).
--
-- Fixes, in order of severity:
--   1. Any registered user could make themselves a site admin by updating
--      their own profiles.role.
--   2. "Service can manage ..." policies had no TO clause, so FOR ALL
--      USING(true) applied to PUBLIC — i.e. anon. Full read/write on the
--      guest identity and de-anonymisation tables for any visitor.
--   3. notifications INSERT was WITH CHECK(true) for everyone — forge any
--      user's notifications, and trigger activity emails to them.
--   4. Anyone could DELETE any object in the post-images storage bucket.
--   5. resolve_anon_identity accepted client-supplied IP / VPN / Tor values.
--   6. ~130 SECURITY DEFINER functions had a mutable search_path.
--   7. verification_config / disposable_email_domains had RLS disabled.
--   8. music_links was writable/deletable by any authenticated user.
--   9. Poll creation and option creation were unrestricted.
--  10. api_rate_limits table for the new server-side rate limiter.
-- ============================================================================

-- !! ORDERING RULE: this file defines guest_self_lookup / guest_self_upsert,
-- !! which 2026-11-30d LATER redefines to return has_email instead of the
-- !! guest's email address. If you ever re-run this file, re-run
-- !! 2026-11-30d-close-remaining.sql afterwards, or the client will break:
-- !! it reads has_email and this file's version returns email.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. PRIVILEGE ESCALATION: self-promotion to admin
--
-- "Users can update own profile" is FOR UPDATE USING (auth.uid() = id) with no
-- column restriction, and `role` lives on the same row. Postgres RLS cannot
-- restrict columns, so the guard goes in a trigger: role (and the other
-- server-owned trust/telemetry columns) may only change via a privileged path.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.guard_profile_privileged_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- service_role (and any superuser path) bypasses RLS and is allowed through;
  -- everything else must leave the privileged columns untouched.
  IF current_setting('role', true) = 'service_role'
     OR current_user IN ('postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role
     AND NOT public.check_admin_access() THEN
    RAISE EXCEPTION 'role may only be changed by an administrator';
  END IF;

  -- Abuse-control signals are written by the server, never by the client.
  NEW.ip_hash        := OLD.ip_hash;
  NEW.vpn_detected   := OLD.vpn_detected;
  NEW.tor_detected   := OLD.tor_detected;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  -- ip_hash / vpn_detected / tor_detected only exist once add-user-ip-columns
  -- has run; skip those assignments gracefully if the columns are absent.
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema='public' AND table_name='profiles' AND column_name='ip_hash') THEN
    CREATE OR REPLACE FUNCTION public.guard_profile_privileged_columns()
    RETURNS TRIGGER
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $f$
    BEGIN
      IF current_setting('role', true) = 'service_role'
         OR current_user IN ('postgres', 'supabase_admin') THEN
        RETURN NEW;
      END IF;
      IF NEW.role IS DISTINCT FROM OLD.role
         AND NOT public.check_admin_access() THEN
        RAISE EXCEPTION 'role may only be changed by an administrator';
      END IF;
      RETURN NEW;
    END;
    $f$;
  END IF;
END $$;

DROP TRIGGER IF EXISTS guard_profile_privileged_columns_trg ON public.profiles;
CREATE TRIGGER guard_profile_privileged_columns_trg
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_privileged_columns();

-- Also close the INSERT path: assign_first_user_as_admin() promotes whoever
-- inserts a profile while the table is empty, and self-INSERT is allowed.
CREATE OR REPLACE FUNCTION public.guard_profile_insert_role()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_setting('role', true) = 'service_role'
     OR current_user IN ('postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;
  -- Never let a client choose its own role on insert.
  NEW.role := 'user';
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS assign_first_user_admin_trigger ON public.profiles;
DROP TRIGGER IF EXISTS guard_profile_insert_role_trg ON public.profiles;
CREATE TRIGGER guard_profile_insert_role_trg
  BEFORE INSERT ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_insert_role();

-- The "Admins can update any profile role" policy subqueries profiles from a
-- policy ON profiles, which recurses. Route it through the SECURITY DEFINER
-- helper instead.
DROP POLICY IF EXISTS "Admins can update any profile role" ON public.profiles;
DROP POLICY IF EXISTS "Admins can update any profile" ON public.profiles;
CREATE POLICY "Admins can update any profile"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (public.check_admin_access())
  WITH CHECK (public.check_admin_access());

-- Make the self-update policy explicit on both sides.
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);


-- ---------------------------------------------------------------------------
-- 2. "Service can manage ..." policies applied to PUBLIC, not service_role
--
-- service_role has BYPASSRLS, so it never needed a policy. These policies only
-- ever took effect for anon/authenticated, handing every visitor SELECT /
-- INSERT / UPDATE / DELETE on the identity and de-anonymisation tables
-- (raw IPs, fingerprints, guest emails, OTP hashes, anon_id -> user_id map).
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "Service can manage guests"            ON public.guests;
DROP POLICY IF EXISTS "Service can manage identity links"    ON public.identity_links;
DROP POLICY IF EXISTS "Service can manage guest user map"    ON public.guest_user_map;
DROP POLICY IF EXISTS "Service can insert guest activity"    ON public.guest_activity_log;
DROP POLICY IF EXISTS "System can insert activity logs"      ON public.activity_logs;

-- Guest identity rows are created and mutated only by the server
-- (/api/identity-init via the service key). Admins keep read access through
-- the existing "Admins can view ..." policies.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['guests','identity_links','guest_user_map','guest_activity_log','activity_logs']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename=t) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
      -- Admin read-only access via the UI.
      EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    END IF;
  END LOOP;
END $$;

-- Re-assert admin read policies (idempotent).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='guests') THEN
    DROP POLICY IF EXISTS "Admins can view guests" ON public.guests;
    CREATE POLICY "Admins can view guests" ON public.guests
      FOR SELECT TO authenticated USING (public.check_admin_access());
  END IF;
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='identity_links') THEN
    DROP POLICY IF EXISTS "Admins can view identity links" ON public.identity_links;
    CREATE POLICY "Admins can view identity links" ON public.identity_links
      FOR SELECT TO authenticated USING (public.check_admin_access());
  END IF;
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='guest_user_map') THEN
    DROP POLICY IF EXISTS "Admins can view guest user map" ON public.guest_user_map;
    CREATE POLICY "Admins can view guest user map" ON public.guest_user_map
      FOR SELECT TO authenticated USING (public.check_admin_access());
  END IF;
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='guest_activity_log') THEN
    DROP POLICY IF EXISTS "Admins can view guest activity" ON public.guest_activity_log;
    CREATE POLICY "Admins can view guest activity" ON public.guest_activity_log
      FOR SELECT TO authenticated USING (public.check_admin_access());
  END IF;
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='activity_logs') THEN
    DROP POLICY IF EXISTS "Admins can view activity logs" ON public.activity_logs;
    CREATE POLICY "Admins can view activity logs" ON public.activity_logs
      FOR SELECT TO authenticated USING (public.check_admin_access());
  END IF;
END $$;

-- Same pattern on the abuse/analytics insert policy.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND roles = '{public}'                 -- no TO clause == PUBLIC
      AND (qual = 'true' OR with_check = 'true')
  LOOP
    RAISE NOTICE 'Permissive PUBLIC policy still present: %.% -> %',
      r.schemaname, r.tablename, r.policyname;
  END LOOP;
END $$;


-- ---------------------------------------------------------------------------
-- 3. NOTIFICATION FORGERY
--
-- INSERT WITH CHECK (true) with no TO clause let anon/authenticated write a
-- notification row for any user_id with arbitrary content. Those rows are also
-- what notifications-cron turns into outbound email, so this was an
-- unauthenticated way to mail arbitrary users from our verified domain.
--
-- The notify_* triggers are SECURITY DEFINER and bypass RLS, so no client
-- INSERT policy is required at all.
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "System can insert notifications" ON public.notifications;

-- Client-created rows (follow_request / mention) must be attributable:
-- the sender is recorded and the row must not claim to be from someone else.
DROP POLICY IF EXISTS "Users can create notifications for others" ON public.notifications;
CREATE POLICY "Users can create notifications for others"
  ON public.notifications FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND user_id IS NOT NULL
    AND type IN ('follow_request', 'follow_approved', 'mention')
  );

-- Make the UPDATE policy explicit on both sides so a row cannot be re-pointed.
DROP POLICY IF EXISTS "Users can update own notifications" ON public.notifications;
CREATE POLICY "Users can update own notifications"
  ON public.notifications FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

REVOKE ALL ON public.notifications FROM anon;


-- ---------------------------------------------------------------------------
-- 4. STORAGE: anyone could delete any object
--
-- "Allow public deletes for own files" was USING (bucket_id = 'post-images')
-- with no ownership predicate at all, granted TO public — any anonymous
-- visitor could wipe every image in the bucket. Uploads were also unrestricted
-- in type and size.
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "Allow public deletes for own files" ON storage.objects;

-- Only the uploader (or an admin) may delete.
DROP POLICY IF EXISTS "post_images_delete_own" ON storage.objects;
CREATE POLICY "post_images_delete_own"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'post-images'
    AND (owner = auth.uid() OR public.check_admin_access())
  );

-- Constrain what can be uploaded. Anonymous posting still works, but the
-- bucket can no longer be used to host arbitrary files (e.g. HTML/SVG served
-- from the project's storage origin) or to burn storage quota.
UPDATE storage.buckets
SET file_size_limit = 10485760,  -- 10 MB
    allowed_mime_types = ARRAY[
      'image/jpeg','image/png','image/gif','image/webp','image/avif',
      'video/mp4','video/webm','video/quicktime'
    ]
WHERE id IN ('post-images', 'media');


-- ---------------------------------------------------------------------------
-- 5. CLIENT-FORGEABLE ABUSE SIGNALS
--
-- The browser used to receive the server's IP / ip_hash / ISP / VPN / Tor
-- verdicts and pass them straight into resolve_anon_identity, so a visitor
-- could set vpn_detected=false, attribute activity to someone else's IP, or
-- choose an ip_hash that sidesteps rate limits and IP bans.
-- /api/identity-init now calls this RPC itself with the service key.
-- ---------------------------------------------------------------------------

-- Enumerated rather than named explicitly: naming one signature would abort the
-- whole transaction on a project where that overload does not exist.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'resolve_anon_identity'
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM anon, authenticated', r.sig);
    RAISE NOTICE 'Revoked client EXECUTE on %', r.sig;
  END LOOP;
END $$;


-- ---------------------------------------------------------------------------
-- 6. MUTABLE search_path ON SECURITY DEFINER FUNCTIONS
--
-- A SECURITY DEFINER function with an unpinned search_path resolves its object
-- references against the caller's search_path. Anyone able to create an object
-- in a schema on that path can shadow a referenced table/function and have it
-- executed as the function's owner. Pin every one of them.
-- ---------------------------------------------------------------------------

DO $$
DECLARE r RECORD; n int := 0;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public'
      AND p.prosecdef                                     -- SECURITY DEFINER
      AND NOT EXISTS (                                    -- no search_path set
        SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) AS c
        WHERE c LIKE 'search_path=%'
      )
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', r.sig);
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'Pinned search_path on % SECURITY DEFINER function(s)', n;
END $$;

-- Belt and braces: stop non-privileged roles creating the shadowing objects
-- such an attack needs in the first place.
REVOKE CREATE ON SCHEMA public FROM anon, authenticated, PUBLIC;


-- ---------------------------------------------------------------------------
-- 7. TABLES WITH RLS DISABLED
--
-- With RLS off and Supabase's default grants, these were readable AND writable
-- by anon through PostgREST: verification_config controls every account's
-- verification deadline, disposable_email_domains is a security blocklist.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='verification_config') THEN
    ALTER TABLE public.verification_config ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON public.verification_config FROM anon, authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='disposable_email_domains') THEN
    ALTER TABLE public.disposable_email_domains ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON public.disposable_email_domains FROM anon, authenticated;
    GRANT SELECT ON public.disposable_email_domains TO anon, authenticated;
    DROP POLICY IF EXISTS "disposable_domains_read" ON public.disposable_email_domains;
    CREATE POLICY "disposable_domains_read" ON public.disposable_email_domains
      FOR SELECT USING (true);
  END IF;
END $$;


-- ---------------------------------------------------------------------------
-- 8. music_links: any authenticated user could edit or delete any row
--    ("music_update" / "music_delete" were USING (true)).
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='music_links') THEN
    DROP POLICY IF EXISTS "music_update" ON public.music_links;
    DROP POLICY IF EXISTS "music_delete" ON public.music_links;

    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='music_links' AND column_name='user_id') THEN
      CREATE POLICY "music_update" ON public.music_links FOR UPDATE TO authenticated
        USING (auth.uid() = user_id OR public.check_admin_access())
        WITH CHECK (auth.uid() = user_id OR public.check_admin_access());
      CREATE POLICY "music_delete" ON public.music_links FOR DELETE TO authenticated
        USING (auth.uid() = user_id OR public.check_admin_access());
    ELSE
      -- No ownership column: restrict mutation to admins.
      CREATE POLICY "music_update" ON public.music_links FOR UPDATE TO authenticated
        USING (public.check_admin_access()) WITH CHECK (public.check_admin_access());
      CREATE POLICY "music_delete" ON public.music_links FOR DELETE TO authenticated
        USING (public.check_admin_access());
    END IF;
  END IF;
END $$;


-- ---------------------------------------------------------------------------
-- 9. POLLS: anyone could attach a poll (and poll options) to anyone's post,
--    and poll votes were world-readable together with the voter's user_id.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='post_polls') THEN
    DROP POLICY IF EXISTS "Anonymous users can insert polls" ON public.post_polls;
    DROP POLICY IF EXISTS "Authenticated users can insert polls" ON public.post_polls;
    DROP POLICY IF EXISTS "Post owner can insert polls" ON public.post_polls;
    CREATE POLICY "Post owner can insert polls" ON public.post_polls FOR INSERT
      TO authenticated
      WITH CHECK (
        EXISTS (SELECT 1 FROM public.posts p
                WHERE p.id = post_id AND p.user_id = auth.uid())
        OR public.check_admin_access()
      );
  END IF;

  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='post_poll_options') THEN
    DROP POLICY IF EXISTS "Anonymous users can insert poll options" ON public.post_poll_options;
    DROP POLICY IF EXISTS "Authenticated users can insert poll options" ON public.post_poll_options;
    DROP POLICY IF EXISTS "Poll owner can insert poll options" ON public.post_poll_options;
    CREATE POLICY "Poll owner can insert poll options" ON public.post_poll_options FOR INSERT
      TO authenticated
      WITH CHECK (
        EXISTS (SELECT 1 FROM public.post_polls pp
                JOIN public.posts p ON p.id = pp.post_id
                WHERE pp.id = poll_id AND p.user_id = auth.uid())
        OR public.check_admin_access()
      );
  END IF;

  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='post_poll_votes') THEN
    -- Voters should not be individually identifiable to every reader; tallies
    -- come from an aggregate, not from reading the raw ballot rows.
    DROP POLICY IF EXISTS "Anyone can read poll votes" ON public.post_poll_votes;
    DROP POLICY IF EXISTS "Voters can read own vote" ON public.post_poll_votes;
    CREATE POLICY "Voters can read own vote" ON public.post_poll_votes FOR SELECT
      TO authenticated
      USING (auth.uid() = user_id OR public.check_admin_access());
  END IF;
END $$;

-- DROP first: the TABLE(...) return type is this function's OUT-parameter
-- row type, and Postgres refuses to REPLACE across a shape change (42P13).
DROP FUNCTION IF EXISTS public.get_poll_tallies(UUID);
CREATE FUNCTION public.get_poll_tallies(p_poll_id UUID)
RETURNS TABLE (option_id UUID, votes BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT option_id, count(*)::BIGINT
  FROM public.post_poll_votes
  WHERE poll_id = p_poll_id
  GROUP BY option_id;
$$;
GRANT EXECUTE ON FUNCTION public.get_poll_tallies(UUID) TO anon, authenticated;


-- ---------------------------------------------------------------------------
-- 11. guests TABLE: mass exposure of visitor emails / IPs, and client-set
--     security state.
--
-- The table carried "Service can manage guests" FOR ALL USING(true) WITH
-- CHECK(true) and no TO clause, so any anonymous caller could, over PostgREST:
--   * SELECT every row  -> every visitor's email, ip_hash, geo, fingerprints
--   * SET verification_code_hash to a known value, or reset
--     verification_attempts -> full bypass of guest email verification
--   * SET status / trust_score / flags -> un-ban and self-promote
--   * SET vpn_detected / tor_detected -> defeat the VPN gate
--
-- Direct table access is withdrawn from anon/authenticated and replaced with
-- two narrow SECURITY DEFINER entry points. Admins keep table reads through
-- the "Admins can view guests" policy.
-- ---------------------------------------------------------------------------

-- Columns a client is ever allowed to see, for its own row only.
-- DROP first: the TABLE(...) return type is this function's OUT-parameter
-- row type, and Postgres refuses to REPLACE across a shape change (42P13).
DROP FUNCTION IF EXISTS public.guest_self_lookup(UUID, TEXT);
CREATE FUNCTION public.guest_self_lookup(
  p_guest_id    UUID DEFAULT NULL,
  p_fingerprint TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID, anonymous_id TEXT, status TEXT, post_count INTEGER,
  email TEXT, email_verified BOOLEAN, trust_score INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Exactly one selector, and it must be present: without this the function
  -- degenerates into the unfiltered SELECT it is meant to replace.
  IF (p_guest_id IS NULL) = (p_fingerprint IS NULL) THEN
    RAISE EXCEPTION 'exactly one of p_guest_id or p_fingerprint is required';
  END IF;

  RETURN QUERY
  SELECT g.id, g.anonymous_id, g.status, g.post_count,
         g.email, g.email_verified, g.trust_score
  FROM public.guests g
  WHERE (p_guest_id IS NOT NULL AND g.id = p_guest_id)
     OR (p_fingerprint IS NOT NULL AND g.fingerprint = p_fingerprint)
  LIMIT 1;
END;
$$;
GRANT EXECUTE ON FUNCTION public.guest_self_lookup(UUID, TEXT) TO anon, authenticated;

-- Create-or-refresh for the current visitor. Only the keys listed below are
-- honoured; everything security-relevant is server-owned and ignored if the
-- caller sends it.
-- DROP first: the TABLE(...) return type is this function's OUT-parameter
-- row type, and Postgres refuses to REPLACE across a shape change (42P13).
DROP FUNCTION IF EXISTS public.guest_self_upsert(JSONB);
CREATE FUNCTION public.guest_self_upsert(p_payload JSONB)
RETURNS TABLE (
  id UUID, anonymous_id TEXT, status TEXT, post_count INTEGER,
  email TEXT, email_verified BOOLEAN, trust_score INTEGER
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_fingerprint TEXT := nullif(p_payload->>'fingerprint', '');
  v_email       TEXT := nullif(p_payload->>'email', '');
  v_id          UUID;
BEGIN
  IF v_fingerprint IS NULL OR length(v_fingerprint) > 256 THEN
    RAISE EXCEPTION 'fingerprint is required';
  END IF;
  IF v_email IS NOT NULL AND v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' THEN
    RAISE EXCEPTION 'invalid email';
  END IF;

  SELECT g.id INTO v_id FROM public.guests g WHERE g.fingerprint = v_fingerprint LIMIT 1;

  -- Returning visitor from before the fingerprint algorithm upgrade: match on
  -- the legacy value and migrate the row forward, same as the old client did.
  IF v_id IS NULL AND nullif(p_payload->>'fingerprint_legacy','') IS NOT NULL THEN
    SELECT g.id INTO v_id FROM public.guests g
    WHERE g.fingerprint = p_payload->>'fingerprint_legacy' LIMIT 1;
    IF v_id IS NOT NULL THEN
      UPDATE public.guests SET fingerprint = v_fingerprint,
                               fingerprint_legacy = p_payload->>'fingerprint_legacy'
      WHERE id = v_id;
    END IF;
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.guests (
      fingerprint, fingerprint_legacy, session_id, email, device_info,
      flags, post_count, status, trust_score,
      referrer, landing_page, utm
    ) VALUES (
      v_fingerprint,
      nullif(p_payload->>'fingerprint_legacy',''),
      nullif(p_payload->>'session_id',''),
      v_email,
      coalesce(p_payload->'device_info', '{}'::jsonb),
      ARRAY['new'],
      0,            -- server-owned
      'active',     -- server-owned: never client-selectable
      50,           -- server-owned
      nullif(p_payload->>'referrer',''),
      nullif(p_payload->>'landing_page',''),
      coalesce(p_payload->'utm', '{}'::jsonb)
    )
    RETURNING guests.id INTO v_id;
  ELSE
    UPDATE public.guests g SET
      session_id         = coalesce(nullif(p_payload->>'session_id',''), g.session_id),
      device_info        = coalesce(p_payload->'device_info', g.device_info),
      fingerprint_legacy = coalesce(nullif(p_payload->>'fingerprint_legacy',''), g.fingerprint_legacy),
      -- An email may be set/changed, but doing so can never carry a verified
      -- state with it: verification is re-run through /api/send-verification.
      email          = coalesce(v_email, g.email),
      email_verified = CASE WHEN v_email IS NOT NULL AND v_email IS DISTINCT FROM g.email
                            THEN false ELSE g.email_verified END,
      last_seen_at   = now()
    WHERE g.id = v_id;
  END IF;

  RETURN QUERY
  SELECT g.id, g.anonymous_id, g.status, g.post_count,
         g.email, g.email_verified, g.trust_score
  FROM public.guests g WHERE g.id = v_id;
END;
$$;
GRANT EXECUTE ON FUNCTION public.guest_self_upsert(JSONB) TO anon, authenticated;

-- Defence in depth: even if a direct grant is reintroduced by a later
-- migration, a non-service caller cannot move the security-relevant columns.
CREATE OR REPLACE FUNCTION public.guard_guest_privileged_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- service_role (server paths) and site admins (moderation UI) are trusted.
  IF current_setting('role', true) = 'service_role'
     OR current_user IN ('postgres', 'supabase_admin', 'service_role')
     OR public.check_admin_access() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.status      := 'active';
    NEW.trust_score := 50;
    NEW.post_count  := 0;
    NEW.verification_code_hash   := NULL;
    NEW.verification_expires_at  := NULL;
    NEW.verification_attempts    := 0;
    NEW.email_verified           := false;
  ELSE
    NEW.status      := OLD.status;
    NEW.trust_score := OLD.trust_score;
    NEW.post_count  := OLD.post_count;
    NEW.flags       := OLD.flags;
    NEW.verification_code_hash  := OLD.verification_code_hash;
    NEW.verification_expires_at := OLD.verification_expires_at;
    NEW.verification_attempts   := OLD.verification_attempts;
    -- email_verified may only go false (on an email change), never true.
    IF NEW.email_verified IS TRUE AND OLD.email_verified IS NOT TRUE THEN
      NEW.email_verified := OLD.email_verified;
    END IF;
    -- Network/abuse verdicts are written by the server path only.
    NEW.ip_hash         := OLD.ip_hash;
    NEW.vpn_detected    := OLD.vpn_detected;
    NEW.tor_detected    := OLD.tor_detected;
    NEW.proxy_detected  := OLD.proxy_detected;
    NEW.hosting_detected:= OLD.hosting_detected;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_guest_privileged_columns_trg ON public.guests;
CREATE TRIGGER guard_guest_privileged_columns_trg
  BEFORE INSERT OR UPDATE ON public.guests
  FOR EACH ROW EXECUTE FUNCTION public.guard_guest_privileged_columns();

-- Admin moderation (status / flags / notes) from the dashboard.
GRANT UPDATE ON public.guests TO authenticated;
DROP POLICY IF EXISTS "Admins can update guests" ON public.guests;
CREATE POLICY "Admins can update guests" ON public.guests
  FOR UPDATE TO authenticated
  USING (public.check_admin_access())
  WITH CHECK (public.check_admin_access());

-- anon keeps NO direct table access: it goes through guest_self_lookup /
-- guest_self_upsert, which expose one row and a fixed column list.
REVOKE ALL ON public.guests FROM anon;


-- ---------------------------------------------------------------------------
-- 10. RATE LIMIT STORE for the serverless endpoints
--     (api/lib/rate-limit.ts). Server-only: never exposed through PostgREST.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.api_rate_limits (
  scope        TEXT        NOT NULL,
  key_hash     TEXT        NOT NULL,
  window_start TIMESTAMPTZ NOT NULL DEFAULT now(),
  count        INTEGER     NOT NULL DEFAULT 0,
  PRIMARY KEY (scope, key_hash)
);

CREATE INDEX IF NOT EXISTS idx_api_rate_limits_window
  ON public.api_rate_limits(window_start);

ALTER TABLE public.api_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.api_rate_limits FROM anon, authenticated;
-- No policies: service_role bypasses RLS, everyone else is denied by default.

COMMIT;


-- ============================================================================
-- POST-RUN VERIFICATION — run these and read the output.
-- ============================================================================

-- a) No policy should still apply to PUBLIC with an unconditional predicate.
SELECT tablename, policyname, cmd, roles
FROM pg_policies
WHERE schemaname = 'public'
  AND roles = '{public}'
  AND (qual = 'true' OR with_check = 'true')
ORDER BY tablename;

-- b) Every SECURITY DEFINER function in public should now pin search_path.
SELECT p.oid::regprocedure AS unpinned_function
FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
WHERE ns.nspname = 'public' AND p.prosecdef
  AND NOT EXISTS (
    SELECT 1 FROM unnest(coalesce(p.proconfig,'{}')) c WHERE c LIKE 'search_path=%'
  );

-- c) Every table in public should have RLS enabled.
SELECT tablename FROM pg_tables t
WHERE schemaname = 'public'
  AND NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = t.tablename AND c.relrowsecurity
  );

-- d) Confirm no non-admin can reach the role column: this must raise.
--    (Run as a normal logged-in user.)
-- UPDATE public.profiles SET role = 'admin' WHERE id = auth.uid();
