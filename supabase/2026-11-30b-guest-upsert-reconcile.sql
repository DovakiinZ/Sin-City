-- ============================================================================
-- RECONCILE 2026-11-30 HARDENING WITH THE 2026-11-26 NETWORK/TRAFFIC WORK
--
-- Run this in the Supabase SQL editor AFTER 2026-11-30-security-hardening.sql.
-- Idempotent. Two things:
--
--   1. The hardening migration did `GRANT SELECT ON public.guests TO
--      authenticated` (whole table), which overwrote the column-scoped grant
--      that refresh_guest_column_grants() had installed on 2026-11-26. RLS
--      means a non-admin sees no rows either way, so nothing was exposed — but
--      the column restriction should not have been dropped. Restored below.
--
--   2. guest_self_upsert predates the traffic-source work, so it ignored
--      referrer / landing_page / utm / geo_mismatch and the email-intel flags.
--      The client no longer writes the guests table directly, so those columns
--      stopped being filled. Added here, with the per-visit "arrival" rule from
--      useGuestFingerprint: an internal tab open must not blank out a known
--      source.
--
-- Note which columns are deliberately NOT accepted: status, trust_score,
-- post_count, flags, verification_*, and the network verdicts (ip_hash,
-- country, city, isp, vpn_detected, tor_detected, network_info). Those are
-- written server-side — the network set by /api/identity-init via
-- resolve_anon_identity, using the IP observed on the request.
-- ============================================================================

-- !! ORDERING RULE: this file defines guest_self_lookup / guest_self_upsert,
-- !! which 2026-11-30d LATER redefines to return has_email instead of the
-- !! guest's email address. If you ever re-run this file, re-run
-- !! 2026-11-30d-close-remaining.sql afterwards, or the client will break:
-- !! it reads has_email and this file's version returns email.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Restore the column-scoped SELECT grant on guests.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('public.refresh_guest_column_grants()') IS NOT NULL THEN
    PERFORM public.refresh_guest_column_grants();
    RAISE NOTICE 'Column-scoped SELECT grant on public.guests restored.';
  ELSE
    -- 2026-11-26b has not run on this project; fall back to revoking the
    -- whole-table grant rather than leaving every column readable.
    REVOKE SELECT ON public.guests FROM anon, authenticated;
    RAISE NOTICE 'refresh_guest_column_grants() not found; whole-table SELECT revoked instead.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. guest_self_upsert: accept attribution + email intelligence.
-- ---------------------------------------------------------------------------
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
  v_arrival     BOOLEAN := coalesce((p_payload->>'is_arrival')::boolean, false);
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
  -- the legacy value and migrate the row forward.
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
      geo_mismatch, referrer, landing_page, utm,
      disposable_email_detected, email_mx_valid, gravatar_hash, has_gravatar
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
      coalesce((p_payload->>'geo_mismatch')::boolean, false),
      nullif(p_payload->>'referrer',''),
      nullif(p_payload->>'landing_page',''),
      coalesce(p_payload->'utm', '{}'::jsonb),
      (p_payload->>'disposable_email_detected')::boolean,
      (p_payload->>'email_mx_valid')::boolean,
      nullif(p_payload->>'gravatar_hash',''),
      (p_payload->>'has_gravatar')::boolean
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
      geo_mismatch   = coalesce((p_payload->>'geo_mismatch')::boolean, g.geo_mismatch),
      -- Traffic source is replaced only on a genuine arrival, so navigating
      -- within the site cannot erase where the visitor actually came from.
      referrer       = CASE WHEN v_arrival THEN nullif(p_payload->>'referrer','') ELSE g.referrer END,
      landing_page   = CASE WHEN v_arrival THEN nullif(p_payload->>'landing_page','') ELSE g.landing_page END,
      utm            = CASE WHEN v_arrival THEN coalesce(p_payload->'utm', g.utm) ELSE g.utm END,
      disposable_email_detected = coalesce((p_payload->>'disposable_email_detected')::boolean, g.disposable_email_detected),
      email_mx_valid            = coalesce((p_payload->>'email_mx_valid')::boolean, g.email_mx_valid),
      gravatar_hash             = coalesce(nullif(p_payload->>'gravatar_hash',''), g.gravatar_hash),
      has_gravatar              = coalesce((p_payload->>'has_gravatar')::boolean, g.has_gravatar),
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

COMMIT;

-- ============================================================================
-- VERIFICATION — both rows must say "hidden from browsers".
-- ============================================================================
SELECT 'guests.ip_hash' AS item,
       CASE WHEN has_column_privilege('anon', 'public.guests', 'ip_hash', 'SELECT')
            THEN 'STILL READABLE' ELSE 'hidden from browsers' END AS status
UNION ALL
SELECT 'guests.device_info',
       CASE WHEN has_column_privilege('anon', 'public.guests', 'device_info', 'SELECT')
            THEN 'STILL READABLE' ELSE 'hidden from browsers' END;

-- Guests must still be unable to write their own trust state.
SELECT 'anon can UPDATE guests' AS item,
       CASE WHEN has_table_privilege('anon', 'public.guests', 'UPDATE')
            THEN 'STILL WRITABLE' ELSE 'blocked (goes via guest_self_upsert)' END AS status;
