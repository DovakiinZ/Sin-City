-- ============================================================================
-- THE DEFAULT-EXECUTE CLASS, PLUS THE POLICIES THE EARLIER PASSES MISSED
-- 2026-11-30 (fifth pass)
--
-- Run in the Supabase SQL editor AFTER 2026-11-30e-unguarded-rpcs.sql.
-- Idempotent. This is the largest of the five and it is the one that matters
-- most, because it fixes two mechanisms the earlier passes reasoned about
-- WRONGLY — not just individual holes.
--
-- MECHANISM 1: CREATE FUNCTION grants EXECUTE to PUBLIC by default.
--   Earlier passes read "no GRANT line" as "not callable from a browser".
--   That is backwards. Every SECURITY DEFINER function in `public` without an
--   explicit REVOKE is callable by `anon`, and SECURITY DEFINER bypasses RLS.
--   So the admin-only policies added in the first pass were being walked around
--   by functions nobody had granted anything to.
--
-- MECHANISM 2: the guard triggers from the first pass exempt the wrong callers.
--   They trust `current_user IN ('postgres','supabase_admin','service_role')`.
--   Inside a SECURITY DEFINER function `current_user` IS the owner — postgres,
--   for anything applied through the SQL editor. So the triggers returned NEW
--   unchanged for exactly the legacy definer RPCs they were meant to stop.
--   That was my error, introduced on 2026-11-30, and it is fixed below.
--
-- Breakage check done first: of the sixteen functions revoked here, only three
-- are referenced anywhere in src/, api/ or lib/ — search_posts,
-- get_or_create_masked_alias and get_presence_status — and all three keep
-- working. The rest are dead client-side.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 0. MECHANISM 2 — fix the guard triggers' exemption test.
--
-- `current_user` is the function OWNER inside a definer function, so it cannot
-- distinguish "the server called this" from "a browser called a legacy RPC
-- which called this". The request's JWT claims can: PostgREST sets
-- request.jwt.claims for every HTTP request, and leaves it unset for psql, the
-- SQL editor and pg_cron. So: trust the service role, trust a context with no
-- HTTP request at all, and trust an authenticated admin. Nothing else.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_trusted_writer()
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Service key through PostgREST.
  IF current_setting('role', true) = 'service_role' THEN RETURN true; END IF;
  -- No HTTP request context: migration, psql, pg_cron.
  IF coalesce(current_setting('request.jwt.claims', true), '') = '' THEN RETURN true; END IF;
  -- A real signed-in administrator.
  RETURN public.check_admin_access();
END;
$$;
REVOKE ALL ON FUNCTION public.is_trusted_writer() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.guard_guest_privileged_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF public.is_trusted_writer() THEN RETURN NEW; END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.status      := 'active';
    NEW.trust_score := 50;
    NEW.post_count  := 0;
    NEW.verification_code_hash  := NULL;
    NEW.verification_expires_at := NULL;
    NEW.verification_attempts   := 0;
    NEW.email_verified          := false;
  ELSE
    NEW.status      := OLD.status;
    NEW.trust_score := OLD.trust_score;
    NEW.post_count  := OLD.post_count;
    NEW.flags       := OLD.flags;
    NEW.verification_code_hash  := OLD.verification_code_hash;
    NEW.verification_expires_at := OLD.verification_expires_at;
    NEW.verification_attempts   := OLD.verification_attempts;
    IF NEW.email_verified IS TRUE AND OLD.email_verified IS NOT TRUE THEN
      NEW.email_verified := OLD.email_verified;
    END IF;
    NEW.ip_hash          := OLD.ip_hash;
    NEW.vpn_detected     := OLD.vpn_detected;
    NEW.tor_detected     := OLD.tor_detected;
    NEW.proxy_detected   := OLD.proxy_detected;
    NEW.hosting_detected := OLD.hosting_detected;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_profile_privileged_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF public.is_trusted_writer() THEN RETURN NEW; END IF;
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'role may only be changed by an administrator';
  END IF;
  NEW.ip_hash      := OLD.ip_hash;
  NEW.vpn_detected := OLD.vpn_detected;
  NEW.tor_detected := OLD.tor_detected;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_profile_insert_role()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF public.is_trusted_writer() THEN RETURN NEW; END IF;
  NEW.role := 'user';
  RETURN NEW;
END;
$$;

-- posts: also pin authorship and the soft-delete flag (H13), not just display.
CREATE OR REPLACE FUNCTION public.guard_post_display_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF public.is_trusted_writer() THEN RETURN NEW; END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.is_pinned  := false;
    NEW.view_count := 0;
    NEW.hidden     := false;
    -- Authorship follows the session, never the payload. A signed-in caller
    -- authors as themselves; an anonymous caller authors as nobody.
    IF auth.uid() IS NOT NULL THEN
      NEW.user_id := auth.uid();
    ELSE
      NEW.user_id := NULL;
    END IF;
  ELSE
    NEW.is_pinned  := OLD.is_pinned;
    NEW.hidden     := OLD.hidden;
    NEW.user_id    := OLD.user_id;     -- no transferring authorship
    NEW.guest_id   := OLD.guest_id;
    NEW.is_deleted := OLD.is_deleted;  -- no undoing a moderator's soft delete
    IF NEW.view_count IS DISTINCT FROM OLD.view_count
       AND NEW.view_count <> COALESCE(OLD.view_count, 0) + 1 THEN
      NEW.view_count := OLD.view_count;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.posts') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema='public' AND table_name='posts' AND column_name='is_pinned') THEN
    DROP TRIGGER IF EXISTS guard_post_display_columns_trg ON public.posts;
    CREATE TRIGGER guard_post_display_columns_trg
      BEFORE INSERT OR UPDATE ON public.posts
      FOR EACH ROW EXECUTE FUNCTION public.guard_post_display_columns();
  END IF;
END $$;


-- ---------------------------------------------------------------------------
-- 1. MECHANISM 1 — withdraw the default PUBLIC EXECUTE grant, schema-wide.
--
-- One statement closes every "no GRANT line, therefore anon-callable" hole at
-- once: resolve_guest_identity (which forges the de-anonymisation graph),
-- generate_ip_fingerprint (which makes every stored ip_hash reversible),
-- get_or_create_masked_alias, can_send_message, start_secure_chat,
-- search_posts, get_popular_posts, archive_inactive_sessions, and anything
-- added later that forgets a REVOKE.
--
-- Explicit grants to anon/authenticated are a DIFFERENT grantee and survive
-- this, so it is not a blanket lockout — it only removes the implicit one.
-- ---------------------------------------------------------------------------
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Restore EXECUTE for functions that carry their own admin guard, so the admin
-- console keeps working. Their guard is the control; the grant never was.
DO $$
DECLARE r RECORD; n int := 0;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public' AND p.prokind = 'f'
      AND pg_get_functiondef(p.oid) ~* '(check_admin_access|is_site_admin\(|is_admin\(auth\.uid)'
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', r.sig);
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'Re-granted EXECUTE to authenticated on % admin-guarded function(s)', n;
END $$;

-- The three the app actually calls. Everything else stayed dead on purpose.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig, p.proname
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public'
      AND p.proname IN ('search_posts', 'get_presence_status',
                        'get_or_create_masked_alias', 'get_global_unread_count',
                        'get_poll_tallies', 'guest_self_lookup', 'guest_self_upsert',
                        'verify_guest_code', 'check_admin_access', 'is_admin',
                        'is_site_admin', 'dm_allowed', 'get_or_create_session',
                        'soft_delete_message', 'get_dm_eligible_users',
                        'account_can_write')
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', r.sig);
    IF r.proname IN ('search_posts', 'get_presence_status', 'get_poll_tallies',
                     'guest_self_lookup', 'guest_self_upsert', 'account_can_write') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon', r.sig);
    END IF;
  END LOOP;
  RAISE NOTICE 'Re-granted EXECUTE for the functions the app calls.';
END $$;


-- ---------------------------------------------------------------------------
-- 2. Explicit revokes — these had real GRANT lines to anon/authenticated, so
--    step 1 does not touch them. Each is SECURITY DEFINER with no guard and a
--    caller-supplied target id.
--
--  resolve_guest_identity        binds any anonymous_id to any user_id at
--                                confidence 100 in guest_user_map +
--                                identity_links. Corrupts the de-anonymisation
--                                graph, which is the product's primary asset.
--  set_guest_verification_code   writes a caller-chosen verification hash AND
--  verify_guest_code             email onto any guest; verify then compares the
--                                client's hash against the client's hash. Guest
--                                email verification was fully forgeable.
--                                (api/verify-code.ts uses the service key.)
--  upsert_guest                  overwrites any guest's email / ip_hash / geo /
--                                vpn+tor verdicts, keyed on a fingerprint; also
--                                a fingerprint -> guest-uuid oracle.
--  update_guest_ip_history       plants arbitrary IP history on any guest,
--                                which the link detector then turns into
--                                manufactured identity links.
--  find_soft_linked_guest        anonymous IP -> guest-uuid oracle; the uuid is
--                                the key the rest of these need.
--  log_activity                  forges rows in the admin forensic log, with a
--                                caller-supplied plaintext IP and actor id.
--  update_user_ip                rewrites ANY user's ip/geo/vpn/tor on profiles.
--                                Clear your own vpn_detected and walk the gate.
--  generate_ip_fingerprint       hashes with a salt committed to this repo, so
--                                any leaked ip_hash reverses in seconds.
--  update_guest_trust_and_flags  recompute/rewrite trust_score and flags on any
--  calculate_guest_trust_score   guest.
--  archive_inactive_sessions     any visitor archives every idle session.
--  start_secure_chat             opens a DM thread with no follow-gate check.
--  can_send_message              moderation-state oracle: reveals whether a
--                                named user is restricted or shadow-muted.
-- ---------------------------------------------------------------------------
DO $$
DECLARE r RECORD; n int := 0;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public'
      AND p.proname IN (
        'resolve_guest_identity', 'set_guest_verification_code', 'verify_guest_code',
        'upsert_guest', 'update_guest_ip_history', 'find_soft_linked_guest',
        'log_activity', 'update_user_ip', 'generate_ip_fingerprint',
        'update_guest_trust_and_flags', 'calculate_guest_trust_score',
        'archive_inactive_sessions', 'start_secure_chat', 'can_send_message',
        'detect_identity_links', 'merge_anon_to_user', 'get_request_ip'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'Revoked % legacy definer function(s) from browser roles', n;
END $$;

-- verify_guest_code is called by api/verify-code.ts with the service key, so it
-- keeps service_role above. Re-granting it to anon would reopen the forgery.


-- ---------------------------------------------------------------------------
-- 3. C2 (critical) — any authenticated user could DELETE every profile.
--
-- fix-avatars.sql created:
--   profiles_insert_update_own  ON profiles FOR ALL TO authenticated
--                               USING (true) WITH CHECK (auth.uid() = id)
--
-- FOR ALL covers DELETE, and WITH CHECK is not consulted for DELETE — so the
-- delete qualifier is literally `true`. No later file drops this policy, and
-- 2026-11-26b revoked SELECT/INSERT/UPDATE from authenticated but not DELETE.
-- One logged-in account could wipe every profile, cascading through follows and
-- game_scores. This is the only destructive finding in the whole audit.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "profiles_insert_update_own" ON public.profiles;
REVOKE DELETE ON public.profiles FROM anon, authenticated;

DROP POLICY IF EXISTS "profiles_insert_own" ON public.profiles;
CREATE POLICY "profiles_insert_own" ON public.profiles
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own" ON public.profiles
  FOR UPDATE TO authenticated
  USING (auth.uid() = id) WITH CHECK (auth.uid() = id);


-- ---------------------------------------------------------------------------
-- 4. Policy fixes. Each is a whole-row UPDATE, a missing WITH CHECK, or a
--    missing TO clause on a table that holds moderation or consent state.
-- ---------------------------------------------------------------------------

-- H9: message_sessions — unblock yourself, or re-point participant_2 at a
-- stranger and hand them the entire thread history.
DO $$
BEGIN
  IF to_regclass('public.message_sessions') IS NULL THEN RETURN; END IF;
  DROP POLICY IF EXISTS "Users can update their own sessions" ON public.message_sessions;
  CREATE POLICY "Users can update their own sessions"
    ON public.message_sessions FOR UPDATE TO authenticated
    USING (auth.uid() = participant_1 OR auth.uid() = participant_2)
    WITH CHECK (auth.uid() = participant_1 OR auth.uid() = participant_2);
  REVOKE UPDATE ON public.message_sessions FROM anon, authenticated;
  GRANT UPDATE (status, last_activity_at) ON public.message_sessions TO authenticated;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
             AND table_name='message_sessions' AND column_name='archived_at') THEN
    GRANT UPDATE (archived_at) ON public.message_sessions TO authenticated;
  END IF;
  RAISE NOTICE 'H9: message_sessions UPDATE narrowed; participants pinned.';
END $$;

-- H10: user_messaging_settings holds BOTH preferences and the moderation flags
-- admin_restrict_user writes. A shadow-muted user could clear their own sanction.
DO $$
DECLARE c text;
BEGIN
  IF to_regclass('public.user_messaging_settings') IS NULL THEN RETURN; END IF;
  DROP POLICY IF EXISTS "Users can update their own settings" ON public.user_messaging_settings;
  CREATE POLICY "Users can update their own settings"
    ON public.user_messaging_settings FOR UPDATE TO authenticated
    USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
  REVOKE UPDATE ON public.user_messaging_settings FROM anon, authenticated;

  -- Preference columns only. is_restricted / is_shadow_muted / trust_level /
  -- messaging_enabled stay server-owned, which is the whole point: those are
  -- what admin_restrict_user writes.
  FOREACH c IN ARRAY ARRAY['allow_messages_from','notify_on_message','auto_archive_days']
  LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
               AND table_name='user_messaging_settings' AND column_name=c) THEN
      EXECUTE format('GRANT UPDATE (%I) ON public.user_messaging_settings TO authenticated', c);
    END IF;
  END LOOP;
  RAISE NOTICE 'H10: moderation flags on user_messaging_settings are server-owned.';
END $$;

-- H11: follows — neither clause pinned follower_id, so you could rewrite a
-- pending request into an accepted follow FROM an arbitrary victim and open a
-- DM with someone who never consented. That is the one thing the follow gate
-- exists to prevent.
DO $$
BEGIN
  IF to_regclass('public.follows') IS NULL THEN RETURN; END IF;
  REVOKE UPDATE ON public.follows FROM anon, authenticated;
  GRANT UPDATE (status) ON public.follows TO authenticated;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
             AND table_name='follows' AND column_name='responded_at') THEN
    GRANT UPDATE (responded_at) ON public.follows TO authenticated;
  END IF;

  -- M5: the social graph, including every unanswered request, was world-readable.
  DROP POLICY IF EXISTS "Follows are viewable by everyone" ON public.follows;
  DROP POLICY IF EXISTS "Anyone can view follows" ON public.follows;
  DROP POLICY IF EXISTS "follows_select_scoped" ON public.follows;
  CREATE POLICY "follows_select_scoped" ON public.follows
    FOR SELECT
    USING (
      status = 'accepted'
      OR auth.uid() = follower_id
      OR auth.uid() = following_id
      OR public.check_admin_access()
    );
  RAISE NOTICE 'H11/M5: follows pinned to status, pending requests no longer public.';
END $$;

-- H12: authenticated kept the default INSERT grant on guests, and
-- "Anon can insert guests" WITH CHECK (true) was never dropped. Mass-create
-- guest rows carrying a victim's fingerprint/ip_hash and the link detector
-- manufactures "alt accounts" for them. guest_self_upsert is the only path now.
DO $$
BEGIN
  IF to_regclass('public.guests') IS NULL THEN RETURN; END IF;
  DROP POLICY IF EXISTS "Anon can insert guests" ON public.guests;
  DROP POLICY IF EXISTS "Guests can insert themselves" ON public.guests;
  REVOKE INSERT ON public.guests FROM anon, authenticated;
  RAISE NOTICE 'H12: direct INSERT on guests withdrawn.';
END $$;

-- H13: posts authorship. "Controlled post insertion" constrains only
-- auth.role(), never user_id, and the UPDATE policy has no WITH CHECK — so a
-- post could be published under another user's byline, authorship transferred
-- after the fact, or a moderator's soft delete undone. The trigger in section 0
-- pins all three; this adds the WITH CHECK the policy was missing.
DO $$
BEGIN
  IF to_regclass('public.posts') IS NULL THEN RETURN; END IF;
  DROP POLICY IF EXISTS "Admins and authors can update posts" ON public.posts;
  CREATE POLICY "Admins and authors can update posts"
    ON public.posts FOR UPDATE TO authenticated
    USING (auth.uid() = user_id OR public.check_admin_access())
    WITH CHECK (auth.uid() = user_id OR public.check_admin_access());
  RAISE NOTICE 'H13: posts UPDATE now has a WITH CHECK; trigger pins authorship.';
END $$;

-- H14: ip_access_audit INSERT had no TO clause, so anon could forge
-- "admin X looked up IP Y" rows in the one table that records who saw whose IP.
-- log_admin_ip_access is SECURITY DEFINER and guarded, so no policy is needed.
DO $$
BEGIN
  IF to_regclass('public.ip_access_audit') IS NULL THEN RETURN; END IF;
  DROP POLICY IF EXISTS "System insert IP access audit" ON public.ip_access_audit;
  REVOKE ALL ON public.ip_access_audit FROM anon, authenticated;
  RAISE NOTICE 'H14: ip_access_audit is no longer client-writable.';
END $$;

-- M3: analytics_events accepted any guest_id/user_id from anon, poisoning the
-- very telemetry an abuse investigation reads.
DO $$
BEGIN
  IF to_regclass('public.analytics_events') IS NULL THEN RETURN; END IF;
  DROP POLICY IF EXISTS "Clients may insert their own events" ON public.analytics_events;
  DROP POLICY IF EXISTS "analytics_insert_own" ON public.analytics_events;
  CREATE POLICY "analytics_insert_own" ON public.analytics_events
    FOR INSERT TO anon, authenticated
    WITH CHECK (user_id IS NULL OR user_id = auth.uid());
  RAISE NOTICE 'M3: analytics_events can no longer be attributed to another user.';
END $$;

-- M4: user_verification is read-only for its owner, but the read included
-- otp_hash. A hash of a six-digit code is brute-forced instantly offline, so a
-- user could self-verify without ever receiving the email and walk through the
-- verification deadline gate.
DO $$
DECLARE cols text;
BEGIN
  IF to_regclass('public.user_verification') IS NULL THEN RETURN; END IF;
  SELECT string_agg(quote_ident(column_name), ', ') INTO cols
  FROM information_schema.columns
  WHERE table_schema='public' AND table_name='user_verification'
    AND column_name NOT LIKE 'otp%';
  IF cols IS NULL THEN RETURN; END IF;
  REVOKE SELECT ON public.user_verification FROM anon, authenticated;
  EXECUTE format('GRANT SELECT (%s) ON public.user_verification TO authenticated', cols);
  RAISE NOTICE 'M4: otp_* columns are no longer readable by the client.';
END $$;

-- M6: notification_email_settings UPDATE had no WITH CHECK, so the row —
-- unsubscribe_token included — could be re-pointed at a victim.
DO $$
BEGIN
  IF to_regclass('public.notification_email_settings') IS NULL THEN RETURN; END IF;
  DROP POLICY IF EXISTS "own email settings update" ON public.notification_email_settings;
  CREATE POLICY "own email settings update" ON public.notification_email_settings
    FOR UPDATE TO authenticated
    USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
  RAISE NOTICE 'M6: notification_email_settings rows can no longer be re-pointed.';
END $$;

-- L4: read-marker and presence UPDATE policies with no WITH CHECK, which let a
-- row be re-pointed at another user (presence spoofing being the notable one).
DO $$
DECLARE t text; col text;
BEGIN
  FOREACH t IN ARRAY ARRAY['user_presence','conversation_reads','session_reads']
  LOOP
    IF to_regclass('public.'||t) IS NULL THEN CONTINUE; END IF;
    SELECT column_name INTO col FROM information_schema.columns
    WHERE table_schema='public' AND table_name=t AND column_name='user_id';
    IF col IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t||'_update_own', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated '
      'USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)',
      t||'_update_own', t);
  END LOOP;
END $$;

COMMIT;


-- ============================================================================
-- STILL OPEN AFTER THIS FILE — needs a decision or a code change, not a grant
--
-- 1. H7 / generate_ip_fingerprint's salt ('sin-city-secure-salt-v1') is
--    committed to this repo, so every ip_hash and ip_fingerprint already stored
--    is reversible by anyone who has read the source. Revoking the function
--    stops new lookups; it does not un-leak the existing hashes. Rotate the
--    salt and re-hash, or accept that historical values are plaintext-equivalent.
--
-- 2. H8 / get_request_ip() takes split_part(xff, ',', 1) — the FIRST
--    X-Forwarded-For entry, which the client can prepend. enforce_ip_block()
--    is a BEFORE INSERT trigger on posts and comments that tests
--    is_ip_blocked(get_request_ip()), so IP bans are bypassable with one
--    request header. Fix is to take the LAST entry, but the correct index
--    depends on your edge topology — confirm before changing it.
--
-- 3. M1 / search_posts does not filter is_registered_only, so
--    select * from search_posts('') returns the full content of every
--    registered-only post to an anonymous caller. Needs a predicate added to
--    the body; left alone here because the function is live in the UI and I
--    could not test the rewrite.
--
-- 4. M2 / get_popular_posts(integer) and get_trending_posts(integer) filter
--    only `draft`, leaking hidden and soft-deleted titles. Zero-argument
--    overloads that DO filter correctly exist in fix-missing-rpc-functions.sql;
--    the integer overloads should be dropped.
--
-- 5. L6 / notifications-setup.sql, fix-avatars.sql and create-site-settings.sql
--    each begin by dropping EVERY policy on their table. Re-running any of them
--    silently reverts this work. They need "do not re-run" banners.
--
-- 6. Admin MFA is still enforced only in React — see the header of
--    2026-11-30e-unguarded-rpcs.sql for the one-line change.
-- ============================================================================


-- ============================================================================
-- VERIFICATION — read every line of output.
-- ============================================================================

-- (a) No function in public may still carry the implicit PUBLIC grant.
SELECT count(*) AS functions_still_public_executable
FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
WHERE ns.nspname = 'public'
  AND has_function_privilege('public', p.oid, 'EXECUTE');

-- (b) Expect 0 rows: the revoked legacy definers must be unreachable.
SELECT p.oid::regprocedure AS still_browser_callable
FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
WHERE ns.nspname = 'public'
  AND p.proname IN ('resolve_guest_identity','upsert_guest','update_user_ip',
                    'log_activity','find_soft_linked_guest','update_guest_ip_history',
                    'set_guest_verification_code','generate_ip_fingerprint')
  AND (has_function_privilege('anon', p.oid, 'EXECUTE')
    OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));

-- (c) Expect f, f: nobody may delete a profile or insert a guest directly.
SELECT has_table_privilege('authenticated','public.profiles','DELETE') AS can_delete_profiles,
       has_table_privilege('authenticated','public.guests','INSERT')   AS can_insert_guests;

-- (d) Expect f: the OTP hash must not be readable by the client.
SELECT has_column_privilege('authenticated','public.user_verification','otp_hash','SELECT')
         AS can_read_otp_hash;

-- (e) Expect 0 rows: no unconditional write policy without a TO clause.
SELECT tablename, policyname, cmd FROM pg_policies
WHERE schemaname='public' AND roles='{public}'
  AND cmd <> 'SELECT' AND (qual='true' OR with_check='true');
