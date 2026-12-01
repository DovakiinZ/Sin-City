-- ============================================================================
-- Fix: posting fails with "permission denied for table posts" (42501)
-- Run once in the Supabase SQL Editor. Safe to re-run.
--
-- Cause: G4 in 2026-11-30g replaced the table-level SELECT grant on posts with
-- per-column grants that leave out author_email. PostgREST answers
-- `select=*` — and the `RETURNING *` behind every `.insert(...).select()` —
-- with a 401/403 as soon as one column is not readable. So creating a post,
-- creating a thread, editing a post and every `select('*')` on posts broke.
--
-- Fix: keep the goal of G4 (no email address is ever served with a post) but
-- reach it differently: the column is forced to NULL on every write, so there
-- is nothing to leak, and the plain table-level SELECT grant comes back.
-- ============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.posts') IS NULL THEN RETURN; END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema='public' AND table_name='posts' AND column_name='author_email') THEN

    -- Whatever a client sends, no email address is stored on a post.
    CREATE OR REPLACE FUNCTION public.posts_strip_author_email()
    RETURNS TRIGGER
    LANGUAGE plpgsql
    SET search_path = public, pg_temp
    AS $fn$
    BEGIN
      NEW.author_email := NULL;
      RETURN NEW;
    END;
    $fn$;

    DROP TRIGGER IF EXISTS posts_strip_author_email_trg ON public.posts;
    CREATE TRIGGER posts_strip_author_email_trg
      BEFORE INSERT OR UPDATE ON public.posts
      FOR EACH ROW EXECUTE FUNCTION public.posts_strip_author_email();

    UPDATE public.posts SET author_email = NULL WHERE author_email IS NOT NULL;
  END IF;

  -- Back to a normal table-level grant, so select=* and RETURNING * work.
  -- Row visibility is still decided by the RLS policies, which are untouched.
  GRANT SELECT ON public.posts TO anon, authenticated;
END $$;

COMMIT;

-- ----------------------------------------------------------------------------
-- Result: expect  select_all_works = true  and  emails_stored = 0.
-- ----------------------------------------------------------------------------
SELECT has_table_privilege('anon', 'public.posts', 'SELECT')          AS select_all_works,
       (SELECT COUNT(*) FROM public.posts WHERE author_email IS NOT NULL) AS emails_stored;
