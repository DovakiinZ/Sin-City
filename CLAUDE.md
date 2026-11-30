---
type: note
date: 2026-11-30
project: Sin-City
status: active
tags: [architecture, security, conventions]
---

# Sin City (cicada.city) — Project Memory

Terminal-style blog / social app. Vite + React 18 + TypeScript SPA, shadcn/ui +
Tailwind, Supabase (auth + Postgres + storage), deployed on Vercel with
serverless functions under `api/`.

## Build / test commands
- **`npm run verify`** — the CI gate: security invariants, api typecheck, tests,
  build. Run this before pushing.
- **`npm run check:security`** — `scripts/security-invariants.mjs`. Asserts the
  invariants from the 2026-11-30 audit: no unsanitised `dangerouslySetInnerHTML`,
  no wildcard CORS, no `VITE_`-prefixed secret, no helper under `api/`, `api/`
  within the 12-function cap, no `Math.random()` for codes, no hard-coded secret
  fallback, no unconditional write policy missing a `TO` clause, no
  `RETURNS TABLE` function recreated with `CREATE OR REPLACE`, and the security
  headers + strict CSP still present in `vercel.json`. Each check maps to a hole
  that was live here; the script is self-tested against injected regressions.
- `npm run dev` — Vite dev server
- `npm run build` — production build
- `npm test` / `npm run test:watch` — Vitest (`tests/*.test.ts`)
- `npm run typecheck:api` — typechecks `api/` against `tsconfig.api.json`
- `npx tsc -p tsconfig.app.json --noEmit` — typechecks `src/`
  (note: the app has pre-existing unrelated type errors; check only your files)

## Key paths
- `api/` — Vercel serverless functions. **Every file under `api/` counts as a
  function, and the Hobby plan caps a deployment at 12.** Helpers must NOT live
  under `api/` — putting two there took the count to 14 and failed the build on
  2026-11-30. **Currently 12 of 12: no headroom.** Adding an endpoint now means
  folding it into an existing one as another `?action=`, the way
  `verification.ts` and `notifications-cron.ts` already do.
- `lib/` — ALL shared code, imported from `api/` as `../lib/x.js`:
  `ip-utils.ts` (client IP + hashing), `cors.ts` (origin allowlist),
  `rate-limit.ts` (fixed-window limiter, constant-time secret compare, CSPRNG
  OTP), `verification-db.ts` (service client),
  `verification-state.ts` (grace/OTP/reminder state machine, pure + unit tested),
  `verification-email.ts`, `notification-email.ts` (pure renderers),
  `network.ts` (geo/VPN lookup).
- `src/lib/sanitize.ts` — **the only** approved path to `dangerouslySetInnerHTML`.
- `supabase/*.sql` — hand-applied migrations, run via the Supabase SQL editor.
  Not a managed migration chain; files are historical and some are superseded.
  Two rules follow from that:
  - **A function that `RETURNS TABLE(...)` must be `DROP FUNCTION IF EXISTS`-ed
    before being recreated.** `CREATE OR REPLACE` cannot change the OUT-parameter
    row type and fails with `42P13`. Hit on 2026-11-30 when `guest_self_upsert`
    changed `email` to `has_email`.
  - **If you re-run an older `2026-11-30*` file, finish with the
    highest-numbered one.** An earlier file can redefine a function that a later
    one narrowed — re-running `-30` or `-30b` alone would put `guest_self_*`
    back to returning the guest's email, which the client no longer expects.

## Architecture decisions that still stand
- **Verification is server-authoritative.** `api/verification.ts` is one
  function dispatching on `?action=` (send-otp / verify-otp / confirm-phone /
  change-email / admin-* / cron) to stay inside the Hobby-plan function limit.
- **Email send is Resend.** Supabase auth mail goes over Resend SMTP; in-app
  OTP/activity mail uses the Resend HTTP API with `FROM_EMAIL`.
- **Cron runs via Supabase pg_cron**, not Vercel cron (Hobby rejects sub-daily).
  Cron endpoints authenticate with `Bearer $CRON_SECRET`.
- **Anonymous posting is a first-class flow.** Guests are rows in `guests`,
  keyed by a browser fingerprint, with a legacy-fingerprint migration path.

## Security conventions — do not regress these
These were all live vulnerabilities fixed on 2026-11-30; see
`.cc-sessions/` for the full audit and `supabase/2026-11-30-security-hardening.sql`.

1. **Never pass user HTML to `dangerouslySetInnerHTML` directly.** Use
   `sanitizeRichText()` / `sanitizeAsciiHtml()` from `src/lib/sanitize.ts`.
   `decodeHtml()` *un-escapes* entities, so `decodeHtml(x)` must always be
   wrapped in a sanitizer. Regression tests: `tests/sanitize.test.ts`.
2. **An RLS policy with no `TO` clause applies to PUBLIC (i.e. `anon`).**
   `service_role` has BYPASSRLS and never needs a policy — so a
   "service can manage" policy written as `FOR ALL USING (true)` grants every
   anonymous visitor full read/write. Always write `TO authenticated` (or
   nothing at all for service-only tables).
3. **`profiles.role` is trust state.** RLS cannot restrict columns, so it is
   guarded by `guard_profile_privileged_columns()` /
   `guard_profile_insert_role()` triggers. Never add a policy that lets a user
   update their own profile without those triggers in place.
4. **Abuse signals (IP, ip_hash, ISP, vpn/tor verdicts, trust_score, status)
   are server-owned.** They must never round-trip through the browser. This is
   why `/api/identity-init` calls `resolve_anon_identity` itself with the
   service key and the RPC is revoked from `anon`/`authenticated`, and why the
   client uses `guest_self_lookup` / `guest_self_upsert` instead of touching
   the `guests` table.
5. **Every `SECURITY DEFINER` function needs `SET search_path = public, pg_temp`.**
6. **Unauthenticated endpoints that spend money or guard a secret go behind
   `allow()`** from `api/lib/rate-limit.ts` (it fails closed).
7. **OTPs use `crypto.randomInt`, never `Math.random()`.**
8. **Shared secrets compare with `secretMatches()`** (constant-time, and fails
   closed when the env var is unset).
9. **CORS is an allowlist** (`api/lib/cors.ts`), never `*`.
10. **No third-party API key may be `VITE_`-prefixed.** Anything `VITE_` is
    inlined into the browser bundle and is therefore public. Proxy it through a
    function instead — `/api/giphy` is the pattern.
11. **CSP ships from `vercel.json` with no `'unsafe-inline'` in `script-src`.**
    Keep inline `<script>` out of `index.html` — the Buffer polyfill lives in
    `src/polyfills.ts` precisely so the CSP can stay strict. Adding a new
    third-party API call means adding its host to `connect-src`.

## Required environment variables
See `.env.example`. `IP_HASH_SALT` and `CRON_SECRET` are now **required**:
the handlers fail closed without them rather than falling back to a published
constant. Changing `IP_HASH_SALT` invalidates all historical `ip_hash` values.

## Gotchas
- Supabase mailer autoconfirm is on, so `email_confirmed_at` is meaningless —
  use the app-level `user_verification` state instead.
- A partial PATCH to the Supabase auth config wipes the whole SMTP block.
- Notification `read` only flips on a bell click; activity emails de-duplicate
  on `emailed_at`, not `read`.
- `gray-matter` only parses static `/posts/*.md`, never user input.
