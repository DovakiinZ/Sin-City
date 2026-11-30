-- ============================================================================
-- MUSIC-LINK URL INJECTION, AND A REGRESSION I INTRODUCED
-- 2026-11-30 (sixth pass)
--
-- Run in the Supabase SQL editor AFTER 2026-11-30f. Idempotent.
--
-- Two items, both traceable to my own earlier work:
--
--   G1 (high)  The first pass fixed music_update and music_delete on
--              music_links and never looked at music_insert, which is
--              WITH CHECK (true) TO authenticated. The stored url is then
--              navigated to with window.location.href for any visitor who
--              types a mood in the terminal. Stored XSS by way of a
--              javascript: URL.
--
--   G2 (bug)   The guard trigger added in 2026-11-30f pins is_deleted for any
--              non-trusted writer, which also blocks an author soft-deleting
--              their OWN post. The UI reports success and removes the card
--              locally while the server silently keeps the row. I broke that;
--              it is fixed here.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- G1 — music_links.url is a navigation target, so it must be constrained at
-- the database, not in React.
--
-- validateMusicUrl() lives in useMusicLinks.ts and only runs inside the
-- admin-gated terminal command, so it is nowhere near the request path: a
-- plain REST insert skips it entirely. Two sinks consume the value —
-- TerminalCommand.tsx (window.location.href) and HearThisButton.tsx
-- (window.open) — and both run for ordinary visitors, so a javascript: URL
-- stored by any logged-in account executes in the app origin where the
-- Supabase session lives.
--
-- Fixed on both axes: only admins may add a music link, AND the url must be
-- one of the five embed hosts regardless of who writes it.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.music_links') IS NULL THEN
    RAISE NOTICE 'G1: music_links not present; skipping.';
    RETURN;
  END IF;

  DROP POLICY IF EXISTS "music_insert" ON public.music_links;
  DROP POLICY IF EXISTS "Authenticated users can insert music links" ON public.music_links;
  DROP POLICY IF EXISTS "Users can insert own music links" ON public.music_links;
  DROP POLICY IF EXISTS "music_insert_admin" ON public.music_links;

  CREATE POLICY "music_insert_admin" ON public.music_links
    FOR INSERT TO authenticated
    WITH CHECK (public.check_admin_access());

  RAISE NOTICE 'G1: music_links INSERT restricted to admins.';
END $$;

-- Belt and braces: the scheme/host constraint applies to every writer,
-- including a future policy change or a service-role path that forgets to
-- validate. A CHECK constraint is the right shape here because the column is
-- a navigation target, not free text.
CREATE OR REPLACE FUNCTION public.is_allowed_music_url(p_url TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT p_url IS NOT NULL AND p_url ~ (
    '^https://('
    || 'open\.spotify\.com'
    || '|music\.youtube\.com'
    || '|(www\.)?youtube\.com'
    || '|youtu\.be'
    || '|(embed\.)?music\.apple\.com'
    || ')/'
  );
$$;
REVOKE ALL ON FUNCTION public.is_allowed_music_url(TEXT) FROM PUBLIC, anon, authenticated;

DO $$
DECLARE bad int;
BEGIN
  IF to_regclass('public.music_links') IS NULL THEN RETURN; END IF;

  -- Report anything already stored that the constraint would reject, rather
  -- than failing the migration on pre-existing data.
  SELECT count(*) INTO bad FROM public.music_links
  WHERE NOT public.is_allowed_music_url(url);

  IF bad > 0 THEN
    RAISE WARNING 'G1: % existing music_links row(s) have a url outside the allowlist. '
                  'Review them before the constraint is enforced: '
                  'SELECT id, platform, title, url FROM public.music_links '
                  'WHERE NOT public.is_allowed_music_url(url);', bad;
  ELSE
    ALTER TABLE public.music_links
      DROP CONSTRAINT IF EXISTS music_links_url_allowlist;
    ALTER TABLE public.music_links
      ADD CONSTRAINT music_links_url_allowlist
      CHECK (public.is_allowed_music_url(url));
    RAISE NOTICE 'G1: url allowlist constraint enforced on music_links.';
  END IF;
END $$;


-- ---------------------------------------------------------------------------
-- G2 — let an author soft-delete their own post again.
--
-- 2026-11-30f pinned is_deleted to stop a user undoing a moderator's delete.
-- It pinned it in both directions, which also broke the author's own delete
-- button in AsciiFeed. The rule that was actually wanted is one-way: an author
-- may set is_deleted false -> true on their own row, and nobody but a trusted
-- writer may move it true -> false.
-- ---------------------------------------------------------------------------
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
    NEW.is_deleted := false;
    -- Authorship follows the session, never the payload.
    IF auth.uid() IS NOT NULL THEN
      NEW.user_id := auth.uid();
    ELSE
      NEW.user_id := NULL;
    END IF;
  ELSE
    NEW.is_pinned := OLD.is_pinned;
    NEW.hidden    := OLD.hidden;
    NEW.user_id   := OLD.user_id;    -- no transferring authorship
    NEW.guest_id  := OLD.guest_id;

    -- Soft delete is one-way for everyone except a trusted writer: the author
    -- may remove their own post, nobody may resurrect one a moderator removed.
    IF NEW.is_deleted IS DISTINCT FROM OLD.is_deleted THEN
      IF COALESCE(OLD.is_deleted, false) = false
         AND NEW.is_deleted = true
         AND auth.uid() IS NOT NULL
         AND auth.uid() = OLD.user_id THEN
        NULL;  -- the author deleting their own post: allowed
      ELSE
        NEW.is_deleted := OLD.is_deleted;
      END IF;
    END IF;

    IF NEW.view_count IS DISTINCT FROM OLD.view_count
       AND NEW.view_count <> COALESCE(OLD.view_count, 0) + 1 THEN
      NEW.view_count := OLD.view_count;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;


-- ---------------------------------------------------------------------------
-- G3 (low) — leaderboard scores are authored entirely by the browser.
--
-- game_scores RLS checks only auth.uid() = user_id; nothing constrains `score`,
-- so one REST insert tops the public leaderboard. A plausibility ceiling is
-- not real anti-cheat — scoring would have to move server-side for that — but
-- it does stop the one-request "9999999" case.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.game_scores') IS NULL THEN RETURN; END IF;
  ALTER TABLE public.game_scores DROP CONSTRAINT IF EXISTS game_scores_score_sane;
  ALTER TABLE public.game_scores
    ADD CONSTRAINT game_scores_score_sane
    CHECK (score >= 0 AND score <= 1000000);
  RAISE NOTICE 'G3: game_scores.score bounded to 0..1000000.';
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'G3 skipped (%): existing rows may fall outside 0..1000000.', SQLERRM;
END $$;

-- ---------------------------------------------------------------------------
-- G4 (medium) — posts.author_email was served to every anonymous visitor.
--
-- CreatePost, AsciiFeed, ManagePosts and useSupabasePosts all wrote
-- author_email on insert, and src/data/posts.ts selected it in the public feed
-- query. posts has no column grants and its SELECT policy is open, so every
-- registered user's email address went out with each post they published. The
-- value was read nowhere in the app.
--
-- The client no longer sends or selects it. Revoked here too, so a future
-- select('*') cannot reintroduce the leak, and the stored values are cleared.
-- ---------------------------------------------------------------------------
DO $$
DECLARE cols text;
BEGIN
  IF to_regclass('public.posts') IS NULL THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema='public' AND table_name='posts' AND column_name='author_email') THEN
    RAISE NOTICE 'G4: posts.author_email not present; nothing to do.';
    RETURN;
  END IF;

  -- Clear what is already stored. It was never used for anything.
  UPDATE public.posts SET author_email = NULL WHERE author_email IS NOT NULL;

  SELECT string_agg(quote_ident(column_name), ', ') INTO cols
  FROM information_schema.columns
  WHERE table_schema='public' AND table_name='posts' AND column_name <> 'author_email';

  REVOKE SELECT ON public.posts FROM anon, authenticated;
  EXECUTE format('GRANT SELECT (%s) ON public.posts TO anon, authenticated', cols);
  REVOKE INSERT (author_email), UPDATE (author_email) ON public.posts FROM anon, authenticated;
  RAISE NOTICE 'G4: posts.author_email cleared and withdrawn from browser roles.';
END $$;


COMMIT;


-- ============================================================================
-- VERIFICATION
-- ============================================================================

-- (a) Expect f: a non-admin may not add a music link.
SELECT EXISTS (
  SELECT 1 FROM pg_policies
  WHERE schemaname='public' AND tablename='music_links' AND cmd='INSERT'
    AND with_check = 'true'
) AS music_insert_still_unconditional;

-- (b) Expect 0 rows: nothing stored outside the embed-host allowlist.
SELECT id, platform, title, url
FROM public.music_links
WHERE NOT public.is_allowed_music_url(url);

-- (c) Author soft-delete must work again, and resurrection must not.
--     Run as a normal signed-in user against one of your own posts:
--       UPDATE posts SET is_deleted = true  WHERE id = '<own post>';  -- should stick
--       UPDATE posts SET is_deleted = false WHERE id = '<own post>';  -- should NOT
--     SELECT is_deleted FROM posts WHERE id = '<own post>';


-- ============================================================================
-- NOT FIXED HERE — needs a design change, flagged rather than guessed at
--
-- posts.guest_id is supplied by the browser on insert, and the public feed
-- ships every post's guest_id to every reader. Together those let an anonymous
-- caller post as somebody else's guest identity:
--
--   1. GET /rest/v1/posts?select=guest_id   -> harvest victim guest uuids
--   2. POST /rest/v1/posts with guest_id = <victim>, user_id = null
--   3. update_guest_post_behavior then increments the VICTIM's post_count and
--      posts_per_hour and re-runs their trust scoring, so abusive content lands
--      under their anonymous identity and drives their score toward blocked.
--
-- The same gap voids the attacker's own limits: the "2 posts then verify email"
-- gate lives only in React, so posting straight to PostgREST — or just rotating
-- guest_id — walks past it.
--
-- The clean fix is for the server to resolve the guest identity: an RPC that
-- takes the anon_token already in localStorage, looks up guest_id itself, and
-- enforces the blocked/restricted and post-count-vs-email_verified gates there.
-- The client would stop sending guest_id at all.
--
-- Why it is not in this file: guard_post_display_columns cannot simply pin
-- guest_id, because anonymous posting legitimately needs it set, and there is
-- nothing for a trigger to validate it against without the token. And the
-- interim half-measure — dropping guest_id from the feed select — would break
-- own-post detection for anonymous visitors (PostCard.tsx:289 compares
-- post.guestId to the viewer's own guest_id to decide whether they may manage
-- their post). Changing that untested risks taking away a guest's ability to
-- delete their own content, which is worse than the griefing vector it closes.
--
-- Recommended order when you pick this up:
--   a. have the feed return a server-computed `is_mine` instead of guest_id,
--   b. move own-post detection onto it,
--   c. REVOKE SELECT (guest_id) ON public.posts FROM anon, authenticated,
--   d. add create_guest_post(p_anon_token, p_payload) and stop sending guest_id.
-- ============================================================================
