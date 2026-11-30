-- ============================================================================
-- CLOSING THE REMAINING OPEN ITEMS — 2026-11-30
--
-- Run in the Supabase SQL editor AFTER 2026-11-30c-second-pass-fixes.sql.
-- Idempotent.
--
--   1. log_guest_security / log_user_security were granted to browser roles and
--      trusted every argument. This turned out to be materially worse than the
--      "accepts client-supplied flags" note in the session log, so it is
--      promoted to a finding of its own (S5) rather than a cleanup.
--
--   2. guest_self_lookup / guest_self_upsert returned the guest's email address
--      to any caller who could name a fingerprint. The client only ever used it
--      as a boolean, so it now returns has_email instead.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. S5 (high): an unauthenticated write primitive into the forensic log.
--
-- log_guest_security is SECURITY DEFINER, granted to anon, and accepts an
-- arbitrary p_guest_id. Three consequences, none of them intended:
--
--   * p_real_ip is inserted verbatim into ip_security_logs — the table the
--     admin panel treats as a record of where a visitor actually came from.
--     Any caller could write a fabricated plaintext IP against any guest,
--     which is evidence poisoning: it frames whoever owns that address.
--
--   * p_vpn_detected is declared DEFAULT FALSE and applied as
--     COALESCE(p_vpn_detected, vpn_detected). Because the default is FALSE and
--     not NULL, calling the function with the argument omitted writes FALSE
--     over a server-determined TRUE — a one-call reset of the VPN flag on any
--     guest row.
--
--   * p_ip_hash / p_isp / p_country / p_city are likewise caller-chosen, so
--     the whole network profile of any guest was writable.
--
-- Nothing legitimate needs this from a browser any more: /api/identity-init
-- calls resolve_anon_identity with the IP it observed on the request, and
-- /api/guest-init POST records visits with the service role. Both write the
-- same columns authoritatively. So the browser loses the grant entirely.
-- ---------------------------------------------------------------------------
DO $$
DECLARE r RECORD; n int := 0;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public'
      AND p.proname IN ('log_guest_security',
                        'log_guest_security_with_claim',
                        'log_user_security')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
    RAISE NOTICE 'Browser roles revoked from %', r.sig;
    n := n + 1;
  END LOOP;
  IF n = 0 THEN
    RAISE NOTICE 'No log_*_security functions found; nothing to revoke.';
  END IF;
END $$;

-- The same class of hole, checked for across the whole schema: any
-- SECURITY DEFINER function still callable from a browser that takes a
-- plaintext-IP argument. Reported, not revoked — read the output.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public' AND p.prosecdef
      AND pg_get_function_identity_arguments(p.oid) ~ '(p_real_ip|p_ip_address|p_ip_encrypted)'
      AND (has_function_privilege('anon', p.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  LOOP
    RAISE WARNING 'Still browser-callable and takes a raw IP argument: %', r.sig;
  END LOOP;
END $$;


-- ---------------------------------------------------------------------------
-- 2. Stop returning the guest's email address to the browser.
--
-- guest_self_lookup takes a fingerprint and returns one row. Fingerprints are
-- derived from browser characteristics, not secrets, so anyone who learns or
-- collides with one could read that visitor's email. The client only ever used
-- the value as `!!existingGuest?.email`, so a boolean is sufficient and the
-- address never has to leave the database.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.guest_self_lookup(UUID, TEXT);
CREATE FUNCTION public.guest_self_lookup(
  p_guest_id    UUID DEFAULT NULL,
  p_fingerprint TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID, anonymous_id TEXT, status TEXT, post_count INTEGER,
  has_email BOOLEAN, email_verified BOOLEAN, trust_score INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF (p_guest_id IS NULL) = (p_fingerprint IS NULL) THEN
    RAISE EXCEPTION 'exactly one of p_guest_id or p_fingerprint is required';
  END IF;

  RETURN QUERY
  SELECT g.id, g.anonymous_id, g.status, g.post_count,
         (g.email IS NOT NULL AND g.email <> '') AS has_email,
         g.email_verified, g.trust_score
  FROM public.guests g
  WHERE (p_guest_id IS NOT NULL AND g.id = p_guest_id)
     OR (p_fingerprint IS NOT NULL AND g.fingerprint = p_fingerprint)
  LIMIT 1;
END;
$$;
GRANT EXECUTE ON FUNCTION public.guest_self_lookup(UUID, TEXT) TO anon, authenticated;

-- Same change to the upsert's return shape, so the two stay interchangeable.
-- DROP first, not CREATE OR REPLACE: the TABLE(...) return type is the
-- function's OUT-parameter row type, and Postgres will not let REPLACE change
-- it (42P13). Nothing in the database depends on this function - the client
-- reaches it over HTTP - so dropping it inside the transaction is safe.
DROP FUNCTION IF EXISTS public.guest_self_upsert(JSONB);
CREATE FUNCTION public.guest_self_upsert(p_payload JSONB)
RETURNS TABLE (
  id UUID, anonymous_id TEXT, status TEXT, post_count INTEGER,
  has_email BOOLEAN, email_verified BOOLEAN, trust_score INTEGER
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
      ARRAY['new'], 0, 'active', 50,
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
      email          = coalesce(v_email, g.email),
      email_verified = CASE WHEN v_email IS NOT NULL AND v_email IS DISTINCT FROM g.email
                            THEN false ELSE g.email_verified END,
      geo_mismatch   = coalesce((p_payload->>'geo_mismatch')::boolean, g.geo_mismatch),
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
         (g.email IS NOT NULL AND g.email <> '') AS has_email,
         g.email_verified, g.trust_score
  FROM public.guests g WHERE g.id = v_id;
END;
$$;
GRANT EXECUTE ON FUNCTION public.guest_self_upsert(JSONB) TO anon, authenticated;

COMMIT;


-- ============================================================================
-- VERIFICATION — read the output.
-- ============================================================================

-- (a) No log_*_security function may be callable from a browser. Expect 0 rows.
SELECT p.oid::regprocedure AS still_browser_callable
FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
WHERE ns.nspname = 'public'
  AND p.proname IN ('log_guest_security','log_guest_security_with_claim','log_user_security')
  AND (has_function_privilege('anon', p.oid, 'EXECUTE')
    OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));

-- (b) The lookup must no longer expose an address. Expect has_email, not email.
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'guest_self_lookup'
ORDER BY ordinal_position;

-- (c) Cumulative check across all four migrations. Expect 0 rows.
SELECT tablename, policyname, cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND roles = '{public}'
  AND (qual = 'true' OR with_check = 'true');
