-- ============================================================================
-- UNGUARDED SECURITY DEFINER RPCs — 2026-11-30 (fourth pass)
--
-- Run in the Supabase SQL editor AFTER 2026-11-30d-close-remaining.sql.
-- Idempotent.
--
-- The first three passes audited RLS policies and table grants thoroughly, and
-- the admin RPCs that live in files named admin-*.sql. What they did not do is
-- read every SECURITY DEFINER function in the repo and check its body for a
-- guard. Doing that turned up seven functions that are granted to browser roles
-- and have no authorisation check at all — the guard is simply absent from the
-- body, so the grant is the only thing standing between any caller and the
-- data. RLS does not help: SECURITY DEFINER runs as the owner and bypasses it,
-- which is exactly how these walk around the admin-only policies added earlier.
--
-- Severity note: F1 is reachable by ANY ANONYMOUS VISITOR with the public anon
-- key. F2 and F3 need only a free account.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- F1 (critical) — anonymous bulk harvesting of every user's email address.
--
-- get_email_from_username(text) exists so people can sign in with a username:
-- it looks the username up in profiles and returns that account's
-- auth.users.email. It is SECURITY DEFINER and GRANTed to `anon`.
--
-- profiles.username is public by design, so an attacker with the anon key out
-- of the JS bundle can walk the username list and collect the matching email
-- for every account. The NULL-vs-value response is also a clean account
-- existence oracle.
--
-- Revoked from both browser roles. Login-by-username now resolves through
-- /api/verification?action=resolve-login-email, which runs with the service
-- key behind the origin allowlist and a per-IP rate limit, so a single
-- interactive lookup still works and bulk enumeration does not.
-- ---------------------------------------------------------------------------
DO $$
DECLARE r RECORD; n int := 0;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public' AND p.proname = 'get_email_from_username'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
    RAISE NOTICE 'F1 revoked from browser roles: %', r.sig;
    n := n + 1;
  END LOOP;
  IF n = 0 THEN RAISE NOTICE 'F1: get_email_from_username not present.'; END IF;
END $$;


-- ---------------------------------------------------------------------------
-- F2 (high) — every user's email AND phone, to any logged-in account.
--
-- There are two near-identically named functions and the app calls both:
--   get_users_with_email   (singular) — admin-guarded, used by UserManagement
--   get_users_with_emails  (plural)   — NO guard, used by AdminDashboard
--
-- The plural one is SECURITY DEFINER, joins auth.users, returns id, username,
-- email, phone, mfa_enabled, created_at, avatar_url for EVERY profile, and is
-- GRANTed to `authenticated`. Any registered account can call it and dump the
-- whole user table including phone numbers.
--
-- Guard added rather than revoked, because AdminDashboard legitimately calls it.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('public.get_users_with_emails()') IS NULL THEN
    RAISE NOTICE 'F2: get_users_with_emails() not present.';
    RETURN;
  END IF;

  EXECUTE $fn$
    CREATE OR REPLACE FUNCTION public.get_users_with_emails()
    RETURNS TABLE (
        id UUID, username TEXT, email VARCHAR, phone TEXT,
        mfa_enabled BOOLEAN, created_at TIMESTAMPTZ, avatar_url TEXT
    )
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $body$
    BEGIN
        IF NOT public.check_admin_access() THEN
            RAISE EXCEPTION 'Access denied';
        END IF;

        RETURN QUERY
        SELECT p.id, p.username::text, au.email::varchar, au.phone::text,
               COALESCE(p.mfa_enabled, false), p.created_at::timestamptz,
               p.avatar_url::text
        FROM public.profiles p
        JOIN auth.users au ON au.id = p.id
        ORDER BY p.created_at DESC;
    END;
    $body$;
  $fn$;

  REVOKE ALL ON FUNCTION public.get_users_with_emails() FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.get_users_with_emails() TO authenticated;
  RAISE NOTICE 'F2 guarded: get_users_with_emails()';
EXCEPTION WHEN OTHERS THEN
  -- The live column list may differ from the repo's. Fail closed rather than
  -- leaving an unguarded function in place.
  RAISE WARNING 'F2 could not be redefined (%); revoking instead.', SQLERRM;
  EXECUTE 'REVOKE ALL ON FUNCTION public.get_users_with_emails() FROM PUBLIC, anon, authenticated';
END $$;


-- ---------------------------------------------------------------------------
-- F3 (high/medium) — five unguarded functions behind the admin detail modals.
--
-- Each is SECURITY DEFINER, GRANTed to `authenticated`, takes a target id as a
-- parameter, and has no guard in its body. Because SECURITY DEFINER bypasses
-- RLS, they read straight past the admin-only policies the earlier passes added:
--
--   get_user_alt_accounts      reads identity_links and self-joins profiles on
--                              ip_hash. identity_links is admin-only at the
--                              table level precisely to prevent this; the RPC
--                              hands any user the de-anonymisation graph for
--                              any target uuid, and uuids are public in post
--                              payloads.
--   get_admin_notes            internal moderation notes about a user, with the
--                              authoring admin's username. Readable BY that user.
--   get_user_risk_score        per-user vpn/tor verdicts and IP-sharing.
--   get_user_engagement_stats  per-user DM counts, last_active, activity hours.
--   get_guest_stats            aggregate guest counts (low impact, same defect).
--
-- A guard cannot be bolted on without rewriting each body, and these are long.
-- They are admin-only features reached from admin screens, so the grant is
-- withdrawn from `authenticated` and given to `service_role`; the admin UI
-- should call them through an API route that checks the role server-side, the
-- way /api/verification?action=admin-list already does.
--
-- CONSEQUENCE, stated plainly: the "alt accounts", "admin notes", "risk score"
-- and "engagement" panels in the user-detail modal will show empty/error until
-- either a guard is added to each body or the UI is pointed at a server route.
-- That is the correct trade: those panels were readable by every registered
-- user, which is worse than them being temporarily unavailable to admins.
-- ---------------------------------------------------------------------------
DO $$
DECLARE r RECORD; n int := 0;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig, p.proname
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public'
      AND p.proname IN ('get_user_alt_accounts', 'get_admin_notes',
                        'get_user_risk_score', 'get_user_engagement_stats',
                        'get_guest_stats')
      -- Only touch the ones that really lack a guard, so this stays correct if
      -- a body is fixed later.
      AND pg_get_functiondef(p.oid) !~* '(check_admin_access|role\s*(::text)?\s*=\s*''admin'')'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
    RAISE NOTICE 'F3 revoked from browser roles (no guard in body): %', r.sig;
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'F3: % unguarded function(s) revoked', n;
END $$;


-- ---------------------------------------------------------------------------
-- F4 — the same defect, swept for across the whole schema.
--
-- Everything above was found by reading function bodies one at a time. This
-- reports every remaining SECURITY DEFINER function in public that is callable
-- from a browser and contains no recognisable authorisation check, so the class
-- is closed rather than just these seven instances. Reported, not revoked:
-- plenty of them legitimately need no guard (they act on auth.uid() only).
-- Read the output and judge each one.
-- ---------------------------------------------------------------------------
DO $$
DECLARE r RECORD; n int := 0;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public' AND p.prosecdef
      AND (has_function_privilege('anon', p.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
      -- no admin guard AND no self-scoping on auth.uid()
      AND pg_get_functiondef(p.oid) !~* '(check_admin_access|is_admin|is_site_admin|role\s*(::text)?\s*=\s*''admin''|auth\.uid\(\))'
      -- takes a caller-supplied target, which is what makes it dangerous
      AND pg_get_function_identity_arguments(p.oid) <> ''
    ORDER BY 1
  LOOP
    RAISE WARNING 'UNGUARDED + browser-callable + takes arguments: %', r.sig;
    n := n + 1;
  END LOOP;
  IF n = 0 THEN
    RAISE NOTICE 'F4: no further unguarded browser-callable functions with arguments.';
  ELSE
    RAISE WARNING 'F4: % function(s) above need review — a guard, or a revoke.', n;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- F5 (high) — the `media` bucket has no folder-ownership boundary.
--
-- Upload paths build `${user.id}/${Date.now()}.${ext}` and look owned, but the
-- INSERT policies never check the path:
--   policies.sql:26-29        with check (bucket_id = 'media')   -- even anon
--   create-media-bucket.sql   + auth.role() = 'authenticated'    -- still no path
--
-- So any user can write into media/<victim-uuid>/..., and the UI will present
-- that file as the victim's upload. The MIME allowlist added on 2026-11-30 does
-- stop HTML/SVG being stored, so this is attribution forgery and quota abuse
-- rather than XSS — but the prefix was never a control.
--
-- The DELETE policy is also simply wrong: it compares auth.uid() to
-- foldername(name)[2], and the uid sits at [1]. It currently fails closed, so
-- media deletion silently never works. Both fixed here.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Allow Public Uploads"              ON storage.objects;
DROP POLICY IF EXISTS "Allow authenticated uploads to media" ON storage.objects;
DROP POLICY IF EXISTS "Allow users to delete own media"   ON storage.objects;
DROP POLICY IF EXISTS "media_insert_own_folder"           ON storage.objects;
DROP POLICY IF EXISTS "media_delete_own_folder"           ON storage.objects;

-- Uploads must land under the caller's own uid, or under the shared
-- thread-media/ prefix the thread composer uses.
CREATE POLICY "media_insert_own_folder"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'media'
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR (storage.foldername(name))[1] = 'thread-media'
    )
  );

CREATE POLICY "media_delete_own_folder"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'media'
    AND (
      owner = auth.uid()
      OR (storage.foldername(name))[1] = auth.uid()::text   -- [1], not [2]
      OR public.check_admin_access()
    )
  );


-- ---------------------------------------------------------------------------
-- F6 (medium) — public.messages has the same whole-row UPDATE defect that was
-- fixed on session_messages in 2026-11-30c. Two DM tables exist; only one was
-- fixed.
--
-- dm-schema.sql:116-124 is FOR UPDATE USING (caller is a participant), with no
-- WITH CHECK and no column grant. The client writes only read_at, but either
-- participant could rewrite any column of the OTHER person's message —
-- content, attachments, sender_id — fabricating what the other party said.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.messages') IS NULL THEN
    RAISE NOTICE 'F6: public.messages not present; skipping.';
    RETURN;
  END IF;

  DROP POLICY IF EXISTS "Users can update messages in own conversations" ON public.messages;
  CREATE POLICY "Users can update messages in own conversations"
    ON public.messages FOR UPDATE
    TO authenticated
    USING (
      EXISTS (SELECT 1 FROM public.conversations c
              WHERE c.id = conversation_id
                AND (c.participant_1 = auth.uid() OR c.participant_2 = auth.uid()))
    )
    WITH CHECK (
      EXISTS (SELECT 1 FROM public.conversations c
              WHERE c.id = conversation_id
                AND (c.participant_1 = auth.uid() OR c.participant_2 = auth.uid()))
    );

  -- RLS cannot restrict columns; the grant has to.
  REVOKE UPDATE ON public.messages FROM anon, authenticated;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema='public' AND table_name='messages' AND column_name='read_at') THEN
    GRANT UPDATE (read_at) ON public.messages TO authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema='public' AND table_name='messages' AND column_name='read') THEN
    GRANT UPDATE ("read") ON public.messages TO authenticated;
  END IF;
  RAISE NOTICE 'F6: public.messages UPDATE narrowed to the read receipt.';
END $$;


-- ---------------------------------------------------------------------------
-- F7 (high) — posts.is_pinned / view_count / hidden were client-settable.
--
-- The feed orders by `is_pinned DESC` and the popular list orders by
-- view_count, but the only pin guard is a FOR UPDATE policy
-- (add-pinned-column.sql) — nothing constrained them on INSERT. Anonymous
-- posting is enabled, so a visitor could insert a post with is_pinned = true
-- and sit above everything for every reader, or set view_count high and top
-- "popular". The client no longer sends these columns; this makes it enforced
-- rather than merely polite.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_post_display_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_setting('role', true) = 'service_role'
     OR current_user IN ('postgres', 'supabase_admin', 'service_role')
     OR public.check_admin_access() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.is_pinned  := false;
    NEW.view_count := 0;
    NEW.hidden     := false;
  ELSE
    NEW.is_pinned  := OLD.is_pinned;
    NEW.hidden     := OLD.hidden;
    -- view_count may only ever move forward, and only by one.
    IF NEW.view_count IS DISTINCT FROM OLD.view_count
       AND NEW.view_count <> COALESCE(OLD.view_count, 0) + 1 THEN
      NEW.view_count := OLD.view_count;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DO $$
DECLARE missing text;
BEGIN
  SELECT string_agg(c, ', ') INTO missing
  FROM unnest(ARRAY['is_pinned','view_count','hidden']) AS c
  WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema='public' AND table_name='posts' AND column_name=c);
  IF missing IS NOT NULL THEN
    RAISE NOTICE 'F7 skipped: posts is missing column(s) %', missing;
  ELSE
    DROP TRIGGER IF EXISTS guard_post_display_columns_trg ON public.posts;
    CREATE TRIGGER guard_post_display_columns_trg
      BEFORE INSERT OR UPDATE ON public.posts
      FOR EACH ROW EXECUTE FUNCTION public.guard_post_display_columns();
    RAISE NOTICE 'F7: posts display columns are now server-owned.';
  END IF;
END $$;


COMMIT;


-- ============================================================================
-- NOT CHANGED HERE — needs your decision
--
-- Admin MFA is enforced only in React. Two independent reviewers found this.
-- AdminDashboard.tsx rejects an aal1 session client-side, but
-- public.check_admin_access() tests ONLY profiles.role, and no policy anywhere
-- references the assurance level. So an attacker holding an admin's password
-- but not their TOTP gets an aal1 token that satisfies every server-side admin
-- gate; the 2FA requirement is cosmetic.
--
-- The one-line fix, deliberately NOT applied because it locks out any admin who
-- has not yet enrolled a TOTP factor — confirm every admin is enrolled first:
--
--   CREATE OR REPLACE FUNCTION public.check_admin_access()
--   RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
--   AS $$
--   BEGIN
--     RETURN (auth.jwt() ->> 'aal') = 'aal2'
--        AND EXISTS (SELECT 1 FROM public.profiles
--                    WHERE id = auth.uid() AND role IN ('admin','super_admin'));
--   END;
--   $$;
-- ============================================================================


-- ============================================================================
-- VERIFICATION — read the output.
-- ============================================================================

-- (a) None of the seven may be browser-callable without a guard. Expect 0 rows.
SELECT p.oid::regprocedure AS still_exposed
FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
WHERE ns.nspname = 'public'
  AND p.proname IN ('get_email_from_username','get_users_with_emails',
                    'get_user_alt_accounts','get_admin_notes',
                    'get_user_risk_score','get_user_engagement_stats','get_guest_stats')
  AND (has_function_privilege('anon', p.oid, 'EXECUTE')
    OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  AND pg_get_functiondef(p.oid) !~* 'check_admin_access';

-- (b) No browser role may reach auth.users through an unguarded definer.
SELECT p.oid::regprocedure AS reads_auth_users_unguarded
FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
WHERE ns.nspname = 'public' AND p.prosecdef
  AND pg_get_functiondef(p.oid) ~* 'auth\.users'
  AND pg_get_functiondef(p.oid) !~* '(check_admin_access|auth\.uid\(\))'
  AND (has_function_privilege('anon', p.oid, 'EXECUTE')
    OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
