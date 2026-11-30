-- ============================================================================
-- SECOND-PASS SECURITY FIXES — 2026-11-30
--
-- The first audit ran against a tree from 2026-11-26 and did not cover the
-- upstream network/VPN/traffic work or the DM layer. This closes the two issues
-- that review found. Run in the Supabase SQL editor; idempotent.
--
--   1. public.site_settings had RLS disabled and no policies, so under
--      Supabase's default grants any anonymous visitor could UPDATE it. That is
--      a site-wide authorisation switch: setting block_vpn=false disables the
--      VPN gate, and setting allow_anonymous_posts=true defeats registered-only
--      mode, because the posts INSERT policy reads this very table.
--
--   2. session_messages UPDATE was a whole-row grant to either DM participant.
--      The policy is named "Users can update read status" and the comment says
--      it exists for read receipts, but RLS cannot restrict columns — so a
--      participant could rewrite the other party's content / gif_url /
--      voice_url, and set sender_id to forge a message as if the other person
--      had sent it. Only is_deleted was protected.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. site_settings: readable by everyone, writable only by admins.
--
-- SELECT must stay open to anon: the posts INSERT policy subqueries this table
-- for allow_anonymous_posts, and an RLS subquery is evaluated with the caller's
-- own privileges — restricting SELECT to admins would silently break anonymous
-- posting. The values are booleans and descriptions, not secrets.
-- /api/guest-init reads block_vpn with the service role, which bypasses RLS.
-- ---------------------------------------------------------------------------
ALTER TABLE public.site_settings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.site_settings FROM anon, authenticated;
GRANT SELECT ON public.site_settings TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.site_settings TO authenticated;

DROP POLICY IF EXISTS "site_settings_read"   ON public.site_settings;
DROP POLICY IF EXISTS "site_settings_insert" ON public.site_settings;
DROP POLICY IF EXISTS "site_settings_update" ON public.site_settings;
DROP POLICY IF EXISTS "site_settings_delete" ON public.site_settings;

CREATE POLICY "site_settings_read" ON public.site_settings
  FOR SELECT USING (true);

CREATE POLICY "site_settings_insert" ON public.site_settings
  FOR INSERT TO authenticated
  WITH CHECK (public.check_admin_access());

CREATE POLICY "site_settings_update" ON public.site_settings
  FOR UPDATE TO authenticated
  USING (public.check_admin_access())
  WITH CHECK (public.check_admin_access());

CREATE POLICY "site_settings_delete" ON public.site_settings
  FOR DELETE TO authenticated
  USING (public.check_admin_access());


-- ---------------------------------------------------------------------------
-- 2. session_messages: direct UPDATE narrowed to the read receipt.
--
-- The RLS policy stays as it is (it correctly scopes rows to the session's
-- participants and blocks is_deleted). What was missing is a *column*
-- restriction, which only a grant can express. The app's single direct update
-- is `{ read_at }` in useSessionMessages.ts, so this is not a behaviour change.
-- Soft delete continues to run through soft_delete_message(), which is
-- SECURITY DEFINER and unaffected by column grants.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.session_messages') IS NULL THEN
    RAISE NOTICE 'session_messages not present; skipping.';
    RETURN;
  END IF;

  REVOKE UPDATE ON public.session_messages FROM anon, authenticated;

  -- read_at is the receipt itself. `read` exists in some older revisions of
  -- this table, so grant it only when present.
  GRANT UPDATE (read_at) ON public.session_messages TO authenticated;

  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'session_messages'
               AND column_name = 'read') THEN
    GRANT UPDATE ("read") ON public.session_messages TO authenticated;
  END IF;
END $$;

COMMIT;


-- ============================================================================
-- VERIFICATION — read the output.
-- ============================================================================

-- (a) A non-admin must not be able to write site_settings. Expect: f / t
SELECT has_table_privilege('anon', 'public.site_settings', 'UPDATE')  AS anon_can_update_settings,
       has_table_privilege('anon', 'public.site_settings', 'SELECT')  AS anon_can_read_settings;

-- (b) RLS must now be on. Expect: t
SELECT relrowsecurity AS site_settings_rls_enabled
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname = 'site_settings';

-- (c) Message content must no longer be writable; the receipt must be.
--     Expect: content = f, read_at = t
SELECT 'content' AS col,
       has_column_privilege('authenticated', 'public.session_messages', 'content', 'UPDATE') AS can_update
UNION ALL
SELECT 'sender_id',
       has_column_privilege('authenticated', 'public.session_messages', 'sender_id', 'UPDATE')
UNION ALL
SELECT 'read_at',
       has_column_privilege('authenticated', 'public.session_messages', 'read_at', 'UPDATE');

-- (d) No table in public should be left without RLS.
SELECT tablename FROM pg_tables t
WHERE schemaname = 'public'
  AND NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = t.tablename AND c.relrowsecurity
  );
