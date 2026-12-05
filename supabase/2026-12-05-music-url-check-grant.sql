-- ============================================================================
-- 2026-12-05 — adding a music link fails for everyone, admins included
--
-- 2026-11-30g added the CHECK constraint music_links_url_allowlist, which
-- calls public.is_allowed_music_url(url), and in the same file revoked
-- EXECUTE on that function from PUBLIC, anon and authenticated.
--
-- A CHECK constraint runs its functions as the role doing the INSERT, not as
-- the table owner. So every insert from the app — which arrives as
-- `authenticated` — fails with
--     42501  permission denied for function is_allowed_music_url
-- before the row is ever compared against the allowlist. The UI reported it
-- as "Failed to add music link. (Did you run the Migration?)".
--
-- The function is an IMMUTABLE regex match on its argument: it reads no table
-- and reveals nothing, so there is nothing to protect by revoking it. The
-- admin-only INSERT policy (music_insert_admin) is untouched and is still
-- what decides who may add a link.
--
-- Safe to re-run.
-- ============================================================================

DO $$
BEGIN
  IF to_regprocedure('public.is_allowed_music_url(text)') IS NULL THEN
    RAISE NOTICE 'is_allowed_music_url not present; run 2026-11-30g first.';
    RETURN;
  END IF;

  GRANT EXECUTE ON FUNCTION public.is_allowed_music_url(TEXT) TO authenticated;
  RAISE NOTICE 'EXECUTE on is_allowed_music_url granted to authenticated.';
END $$;

-- Verification: expect has_execute = true, and the constraint and the
-- admin-only insert policy both listed.
SELECT has_function_privilege('authenticated', 'public.is_allowed_music_url(text)', 'EXECUTE')
         AS has_execute;

SELECT conname FROM pg_constraint
WHERE conrelid = 'public.music_links'::regclass AND contype = 'c';

SELECT policyname, cmd, roles, with_check FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'music_links' AND cmd = 'INSERT';
