---
type: session
date: 2026-11-30
project: Sin-City
status: completed
tags: [security, audit, pentest, rls, xss, supabase, vercel]
---

# Security audit + hardening pass — 2026-11-30

Full white-box review of the web app: 12 serverless functions, 101 Supabase SQL
files (RLS policies, SECURITY DEFINER RPCs, storage buckets), the React client's
DOM sinks, dependency tree, git history, and HTTP response headers.

## What was found

### Critical

| # | Issue | Impact |
|---|---|---|
| C1 | **Stored XSS** — `PostCard.tsx` rendered `decodeHtml(post.content)` through `dangerouslySetInnerHTML` with no sanitizer anywhere in the repo. `decodeHtml` actively un-escapes entities. | Any anon/authenticated poster executes JS in every reader's browser → Supabase session JWT + refresh token exfiltrated from `localStorage` → account takeover, including admins. |
| C2 | **Privilege escalation to admin** — `profiles` had `FOR UPDATE USING (auth.uid() = id)` with no column restriction, and `role` lives on that row. | `UPDATE profiles SET role='admin' WHERE id=auth.uid()` from any logged-in user. Unlocks the entire admin surface, all of which gates on `check_admin_access()` → user emails, raw IPs, the de-anonymisation graph, IP blocking, DM moderation. |
| C3 | **RLS policies applied to PUBLIC, not service_role** — `guests`, `identity_links`, `guest_user_map` each carried `"Service can manage …" FOR ALL USING (true) WITH CHECK (true)` with **no `TO` clause**. `service_role` has BYPASSRLS and never needed a policy, so these only ever took effect for `anon`. | Any anonymous visitor could read every guest's email / ip_hash / fingerprints / geo, read the `anon_id → user_id` map (destroying the platform's anonymity guarantee), set `verification_code_hash` to a known value (full email-verification bypass), reset `verification_attempts`, and rewrite `status` / `trust_score` to un-ban themselves. |
| C4 | **Storage: anyone could delete any file** — `"Allow public deletes for own files" … FOR DELETE TO public USING (bucket_id = 'post-images')` had no ownership predicate. | Unauthenticated destruction of every image in the bucket. Uploads were also unconstrained in type and size (arbitrary file hosting on the Supabase origin). |

### High

| # | Issue | Impact |
|---|---|---|
| H1 | **Open mail relay** — `api/send-verification.ts`: no auth, no rate limit, `CORS: *`, and a non-existent `guest_id` updated 0 rows without error yet still sent the email. | Mail any address, unlimited, branded as Sin City, on your Resend quota → spam/phishing + sender-reputation and domain blacklisting. |
| H2 | **Notification forgery → email amplification** — `notifications` INSERT was `WITH CHECK (true)` with no `TO` clause. Those rows are what `notifications-cron` turns into outbound mail. | Forge any user's notifications, and trigger unsolicited email to any user from your verified domain. |
| H3 | **Client-forgeable abuse signals** — `/api/identity-init` returned `_identity_params` (real IP, ip_hash, ISP, `vpn_detected`, `tor_detected`) to the browser, which passed them into `resolve_anon_identity` (granted to `anon`). | Set `vpn_detected: false` to defeat the VPN gate; attribute activity to someone else's IP; choose an `ip_hash` that evades rate limits and IP bans. |
| H4 | **~130 `SECURITY DEFINER` functions with a mutable `search_path`.** | Classic Supabase escalation: anyone able to create an object in a schema on the caller's search_path can shadow a referenced table/function and have it execute as the function owner. |
| H5 | **Predictable OTPs** — both `generateOtp()` (`lib/verification-state.ts`) and `send-verification.ts` used `Math.random()`. | V8's PRNG state is recoverable from a handful of observed outputs → subsequent verification codes are predictable. |
| H6 | **Hard-coded IP hash salt** — `IP_HASH_SALT` defaulted to the literal `'sin-city-guest-salt-2024'` in three files, in a repo pushed to GitHub. | With the salt known, the 2³² IPv4 space brute-forces in seconds — every stored `ip_hash` is reversible, so the pseudonymisation was decorative. |
| H7 | **Dependency CVEs** — `react-router-dom` (XSS via open redirect), `@tiptap/core` (`mergeAttributes()` turns `__proto__` into executable DOM attributes) among 20 production advisories. | Both are XSS-adjacent in an app whose editor is TipTap. |
| H8 | **No security headers at all** in `vercel.json`. | No CSP (so C1 had no second line of defence), no HSTS, clickjackable, MIME-sniffable. |

### Medium / Low

- **`api/og/[slug].ts`**: PostgREST filter injection via `` .or(`id.eq.${slug},slug.eq.${slug}`) `` (attacker-controlled filter string on `posts`); HTML injection — `postUrl` was interpolated unescaped into `href`, `og:url` and a `<meta http-equiv="refresh">`, reachable by sending a crawler User-Agent; Host-header reflection into the redirect `Location`.
- **OTP brute force**: `api/verify-code.ts` had no rate limit of its own. `verify_guest_code` caps at 5 attempts per guest row, but that counter was itself client-writable via C3, and guest ids could be rotated.
- **Non-constant-time `CRON_SECRET` compare**, and `!== \`Bearer ${undefined}\`` meant an unset secret was matchable by sending the literal string.
- **`music_links`**: `music_update` / `music_delete` were `TO authenticated USING (true)` → any logged-in user could edit or delete any row.
- **Polls**: anyone could attach a poll (and options) to anyone else's post; `post_poll_votes` was world-readable *with voter `user_id`* → ballot privacy leak.
- **Loose origin check**: `detectPlatform()` used `url.includes('spotify.com')`, so `https://evil.test/?x=spotify.com` passed as a music link.
- **RLS disabled** on `verification_config` (controls every account's verification deadline) and `disposable_email_domains` (a security blocklist) → anon-writable through PostgREST under Supabase's default grants.
- **`api/ascii.ts`**: unauthenticated upload with no size or MIME limit, no rate limit, `Date.now()` temp filenames colliding across concurrent invocations, no cleanup on abort.
- **Unauthenticated third-party fan-out**: `guest-init`, `email-check`, `music-metadata` were uncapped with `CORS: *` → usable as free geo-IP / Gravatar / oEmbed proxies, and `?debug_ip=1` echoed every inbound header.
- **Verbose error leakage**: `send-verification` returned raw `dbError.message` to clients.

### Checked and clean
- **No secrets in git history.** `.env` was committed once (`e338b14`, later removed) but contained only `VITE_SUPABASE_URL` + the anon key — both public by design. No service-role key, no Resend key, ever committed.
- **No SSRF** in `music-metadata`: all `fetch()` targets are fixed oEmbed hosts with the URL as an encoded query param.
- **Email templates escape correctly** (`lib/notification-email.ts` → `esc()`), so H2 could not be escalated into HTML injection inside the emails.
- **`gray-matter`** only parses static `/posts/*.md`, never user input, so its `js-yaml` / `lodash` advisories are unreachable.
- RLS was enabled on every table except the two noted above.

## What was changed

**Client**
- New `src/lib/sanitize.ts` — DOMPurify allowlist, `javascript:`/`data:` URL blocking, `rel="noopener noreferrer nofollow ugc"` forced on surviving links. Wired into all 3 user-content sinks (`PostCard` ×2, `AsciiTools`, `ImageToAsciiConverter`).
- `tests/sanitize.test.ts` — 11 regression tests covering script tags, event handlers, `javascript:` hrefs, iframes/objects/forms, SVG `onbegin`, and the exact entity-escaped shape `decodeHtml` un-escapes.
- `useIdentity.ts` / `useGuestFingerprint.ts` — stop sending trust signals to RPCs; read/write guests through `guest_self_lookup` / `guest_self_upsert`.
- `index.html` — removed the inline Buffer polyfill (duplicate of `src/polyfills.ts`) so the CSP can drop `'unsafe-inline'` from `script-src`.

**Serverless**
- New `api/lib/cors.ts` (origin allowlist) and `api/lib/rate-limit.ts` (fail-closed fixed-window limiter, `secretMatches()`, `secureOtp()`).
- `send-verification.ts` — guest row must exist; per-IP (5/h), per-guest (5/day) and 60s cooldown caps; CSPRNG OTP; generic errors.
- `verify-code.ts` — per-IP (20/10min) and per-guest (10/10min) attempt caps.
- `og/[slug].ts` — rewritten: slug validated as UUID-or-slug, separate `.eq()` filters instead of a built `.or()` string, every interpolation escaped, Host allowlisted.
- `identity-init.ts` — calls `resolve_anon_identity` itself with the service key; `_identity_params` and `_server_data` no longer returned.
- `ascii.ts` — 8 MB / 1-file / MIME limits, per-IP cap, random temp names, `maxBuffer`, cleanup on abort.
- `guest-init.ts`, `email-check.ts`, `music-metadata.ts` — allowlisted CORS, per-IP caps, hostname-based platform detection, `debug_ip` disabled in production.
- `verification.ts`, `notifications-cron.ts` — constant-time, fail-closed cron auth.
- `ip-utils.ts` + both inlined copies — salt fallback removed, fails closed.

**Database** — `supabase/2026-11-30-security-hardening.sql` (idempotent, **not yet applied**)
- Role-guard triggers on `profiles` (update + insert); recursion-free admin policy.
- Dropped the PUBLIC `FOR ALL USING(true)` policies; revoked anon grants on the identity tables; admin-only read policies restored.
- `notifications` INSERT narrowed to authenticated + attributable types; `anon` revoked.
- `guest_self_lookup` / `guest_self_upsert` RPCs + `guard_guest_privileged_columns()` trigger; `guests` direct access revoked from `anon`.
- Storage: ownership-scoped DELETE; bucket MIME allowlist + 10 MB cap.
- `resolve_anon_identity` revoked from `anon`/`authenticated` (all overloads).
- Loop that pins `search_path` on every unpinned `SECURITY DEFINER` function; `REVOKE CREATE ON SCHEMA public`.
- RLS enabled on `verification_config` / `disposable_email_domains`.
- `music_links` ownership policies; poll-ownership policies; `get_poll_tallies()` so counts stay public while ballots don't.
- `api_rate_limits` table (service-role only).
- Four verification queries at the end.

**Dependencies** — production advisories 20 → 3. Upgraded `react-router-dom` and the TipTap packages (both XSS-relevant); `overrides` added for 12 transitive packages. Added `dompurify` and `jsdom` (dev).

**Headers** — full `vercel.json` set: CSP (strict `script-src`, `frame-ancestors 'none'`, `object-src 'none'`), HSTS preload, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, COOP, plus `no-store` on API routes (excluding `/api/og` so social cards stay cacheable).

## Verification
- `npx tsc -p tsconfig.app.json --noEmit` — no errors in any touched file (the app has pre-existing unrelated errors).
- `npm run typecheck:api` — clean.
- `npm run build` — succeeds.
- `npm test` — 43/43 pass (was 32; +11 XSS regression tests).

## Done after the audit (reported by Bassam, 2026-11-30)
- `supabase/2026-11-30-security-hardening.sql` applied in the Supabase SQL editor.
- `IP_HASH_SALT` and `CRON_SECRET` set in Vercel. The new salt means historical
  `ip_hash` values no longer correlate with freshly computed ones.

C2 / C3 / C4 are therefore closed. Not independently verified from here — no DB
or Vercel access in that session — so if anything behaves oddly, re-run the four
verification queries at the bottom of the migration first.

## Merge with origin/main (2026-11-30, after the audit)
Local `main` turned out to be 5 commits behind `origin/main`, so the audit above
ran against a tree from 2026-11-26. The upstream work (server-recorded IPs, VPN
gate, admin-only network columns, traffic source) overlapped this pass in
`guest-init.ts`, `identity-init.ts`, `ip-utils.ts` and `useGuestFingerprint.ts`.
Resolved by taking upstream's refactor as the base — it moves onto the shared
`api/lib/ip-utils` + `lib/network` modules and is the better structure — and
re-applying the security changes on top:

- `ip-utils.ts` auto-merged. Upstream had independently fixed the spoofable
  header order (Vercel headers first, CDN headers last resort), which was one of
  the medium findings; the fail-closed salt sits alongside it.
- `identity-init.ts`: upstream's slimmer version still returned
  `_identity_params`, so H3 was reintroduced upstream and re-fixed here. The
  `_server_data` interface field is gone — its comment claimed "NEVER exposed to
  client" while the handler spread it into the response.
- `guest-init.ts`: kept upstream's VPN gate and server-side visit recording;
  added the origin allowlist, a per-IP cap on the geo-lookup GET, and
  production-gated `debug_ip`. The POST gate is deliberately *not* rate-limited —
  it fails open by design and capping it could lock visitors out.
- `useGuestFingerprint.ts`: `guest_self_upsert` now carries upstream's
  per-visit traffic-source semantics (`getSessionTouch` / `isArrival`).
- **Discovered**: `2026-11-26b` leaves `role` out of `profile_private_columns()`,
  so `authenticated` kept column-level UPDATE on it. C2 was still open after that
  migration; the trigger in the hardening migration is what actually closes it.
  The two changes are complementary, not redundant.

Also note the ordering mistake this exposed: the DB migration was applied before
the client that depends on it shipped, which broke anonymous visitors in
production until the deploy landed. For coupled DB/client changes, ship the code
first.

## Deploy failure after the push (2026-11-30)
Two Vercel deployments failed. Cause: **every file under `api/` is deployed as a
Serverless Function, and the Hobby plan allows 12 per deployment.** `api/` was
already at 12 — commit `8392506` had deleted an endpoint to free a slot — so
`api/lib/cors.ts` + `api/lib/rate-limit.ts` took it to 14.

Fixed by moving all three helpers to the root `lib/`, which is where this repo
already keeps shared code precisely because it sits outside `api/`. `api/lib/`
is gone; 11 functions, one slot of headroom. `tsconfig.api.json` was widened to
all nine entry points at the same time, which surfaced (and fixed) four
pre-existing `unknown`-typed `response.json()` sites.

Ruled out by checking rather than assuming: the npm `overrides` added during the
audit are *not* a lockfile-sync problem — `npm ci --dry-run` resolves cleanly,
npm 10 does not record `overrides` in the lockfile root, and they are applied in
resolution (js-yaml 4.3.2, lodash 4.18.1).

**Lesson for this repo: never put a helper under `api/`.** Recorded in CLAUDE.md.

## Second pass — the unreviewed surface (2026-11-30)
Covered what the first audit missed: the five upstream commits
(`2026-11-26`, `2026-11-26b`, `2026-11-26c`, `lib/network.ts`, `VpnGuard.tsx`,
`src/lib/tracking.ts`, the admin components) and the DM/messaging layer
(`messaging-schema.sql`, `dm-schema.sql`, `follow-requests-and-dm-gate.sql`,
`dm-archive-only.sql`, chat schemas), plus comments / reactions / follows /
bookmarks / presence / poll votes.

### Found

| # | Issue | Impact |
|---|---|---|
| S1 (high) | **`site_settings` had RLS disabled and no policies.** Created by `2026-11-26` with `CREATE TABLE IF NOT EXISTS` and never secured, so Supabase's default grants left it writable by `anon` over PostgREST. | It is a site-wide authorisation switch. `block_vpn=false` disables the VPN gate; `allow_anonymous_posts=true` defeats registered-only mode, because the `posts` INSERT policy in `create-site-settings.sql` subqueries this table. Two separate gates, both flippable by any visitor. |
| S2 (medium) | **DM message tampering / forgery.** `"Users can update read status"` on `session_messages` scopes rows to the session's participants but is a whole-row UPDATE — RLS cannot restrict columns. | Either participant could rewrite the other party's `content` / `gif_url` / `voice_url` after the fact, and set `sender_id` to fabricate a message as if the other person had sent it. Only `is_deleted` was protected. |
| S3 (low) | **The VPN gate is advisory, not enforced.** `VpnGuard.tsx` renders a block screen from the `/api/guest-init` POST response and caches the verdict in `localStorage` (`sin_city_access_gate`). No RLS policy or write path consults `block_vpn`. | Bypassable by editing localStorage or calling the Supabase API directly. Fine as friction against casual abuse; it is not a control, and the upstream commit message reads as though it were. |
| S4 (low) | **`VITE_GIPHY_API_KEY` ships in the client bundle** (`GifPicker.tsx`, `chat/MediaComposer.tsx`). | Extractable from the JS, so the Giphy quota is abusable. Inherent to a browser-side Giphy call; a small proxy endpoint would fix it, and there is now one free function slot. |

### Checked and clean
- `2026-11-26` is well built: `record_user_visit` is `REVOKE`d from
  anon/authenticated and granted only to `service_role`, `get_users_with_activity`
  is admin-guarded, `ip_security_logs` is admin-read-only, `search_path` pinned.
- `2026-11-26c` analytics RPCs are all admin-guarded with `search_path` set.
- `src/lib/tracking.ts` clamps referrer/landing_page to 500 chars and the UTM
  keys to a fixed list, and the admin components render them through JSX (no
  `dangerouslySetInnerHTML` anywhere under `src/components/admin/`), so
  attacker-chosen `?utm_source=` cannot become stored XSS in the admin panel.
- DM row scoping is otherwise correct: SELECT/INSERT on `session_messages` and
  `message_sessions` are participant-scoped, hard delete has been removed in
  favour of `soft_delete_message()`, and the follow gate is enforced in
  `dm_allowed()` / `get_or_create_session()` rather than client-side.
- `notification_email_settings`, `comments`, `reactions`, `follows`,
  `bookmarks`, `post_poll_votes` are all owner-scoped.
- No hardcoded secrets in `src/` — every key reads from `import.meta.env`.
- `site_settings` was the only remaining table in `public` without RLS.

### Fixed
`supabase/2026-11-30c-second-pass-fixes.sql` — S1 (RLS + public read +
admin-only write) and S2 (column-level `GRANT UPDATE (read_at)`, replacing the
whole-row grant; the app's only direct update is `{ read_at }` in
`useSessionMessages.ts`, so behaviour is unchanged). S3 and S4 are reported, not
changed: both are product decisions rather than defects.


## Migrations applied (reported by Bassam, 2026-11-30)
All three are in: `2026-11-30-security-hardening.sql`,
`2026-11-30b-guest-upsert-reconcile.sql`, `2026-11-30c-second-pass-fixes.sql`.
C1-C4, H1-H8, S1 and S2 are therefore closed.

Caveat worth keeping: none of the DB state was verified from the session — there
was no database access at any point, so every SQL fix is verified-by-design, not
verified-in-place. The verification queries at the foot of each migration are the
only evidence. If anything misbehaves, run those first; the ones that matter are
`anon_can_update_settings = f`, `content = f / read_at = t`, and query (d)
returning no rows.

## Third pass - closing the open list (2026-11-30)

### S5 (high) - found while closing, promoted from a cleanup note
The log had `log_guest_security_v2` down as "still accepts client-supplied
VPN/IP flags", filed under maintenance. Reading the actual definition
(`ip-security-plaintext.sql:74`) showed that was an understatement. The function
is `SECURITY DEFINER`, granted to `anon`, and takes an arbitrary `p_guest_id`:

- `p_real_ip` is inserted verbatim into `ip_security_logs` - the table the admin
  panel treats as the record of where a visitor really came from. Any caller
  could write a fabricated plaintext IP against any guest, which frames whoever
  owns that address.
- `p_vpn_detected` is declared `DEFAULT FALSE` and applied as
  `COALESCE(p_vpn_detected, vpn_detected)`. Because the default is FALSE rather
  than NULL, calling it with the argument omitted writes FALSE over a
  server-determined TRUE - a one-call VPN-flag reset on any guest row.
- `p_ip_hash` / `p_isp` / `p_country` / `p_city` were caller-chosen too, so a
  guest's whole network profile was writable.

Revoked from browser roles in `2026-11-30d`, and the client call block removed.
Nothing legitimate needed it: `/api/identity-init` already writes those columns
through `resolve_anon_identity` with the IP observed on the request.

**Known loss:** the old-post claiming that rode along on
`log_guest_security_with_claim`. That function is called by the client but is not
defined in any file in this repo, so its logic could not be ported. If the
claiming behaviour matters, it needs reimplementing server-side.

### Also closed
- **Email no longer leaves the database.** `guest_self_lookup` returned the
  guest's address to anyone who could name a fingerprint, and fingerprints are
  derived from browser characteristics rather than being secrets. Checked every
  consumer first: the client only ever evaluated `!!existingGuest?.email`, so
  both RPCs now return `has_email BOOLEAN`.
- **`api/unread-count.ts`** no longer puts the service-role key in the query
  path. It passed the service key as `apikey` while overriding `Authorization`
  with the user's JWT - RLS did still apply, because PostgREST takes the role
  from the Authorization header, but it was one override away from bypassing RLS
  and nothing in the file said so. Now the anon key, which makes it explicit.
- **Production dependency advisories: 3 to 0.** `zod` turned out not to be
  imported anywhere in `src/`, `api/` or `lib/` - an unused dependency, so it
  was removed rather than upgraded through a breaking major. `react-router-dom`
  went to 7: the app uses only `BrowserRouter` / `Routes` / `Route` / `Link` /
  `Navigate` / `useNavigate` / `useParams` / `useSearchParams` / `useLocation`,
  all of which v7 keeps, and none of the data-router or framework-mode APIs
  that the v6-to-v7 migration actually breaks.
- **S4, the Giphy key.** It was read as `VITE_GIPHY_API_KEY` in three
  components; anything `VITE_`-prefixed is inlined into the published bundle, so
  the key was extractable and the quota spendable. New `api/giphy.ts` proxies
  search and trending with the key in `GIPHY_API_KEY` (no prefix), rate-limited
  per IP, returning only the fields the pickers render so nothing else travels
  from upstream to the client. Upstream error bodies are never forwarded, since
  Giphy echoes the request with the key in it.

**This puts `api/` at 12 functions of 12.** No headroom. Set `GIPHY_API_KEY` in
Vercel and delete `VITE_GIPHY_API_KEY`; if you would rather keep the slot free
than close a quota-abuse issue, reverting `api/giphy.ts` and the three client
call sites is the whole change.

## Migrations applied
All four are in: `2026-11-30-security-hardening.sql`,
`-30b-guest-upsert-reconcile.sql`, `-30c-second-pass-fixes.sql`,
`-30d-close-remaining.sql`. `-30d` failed on first attempt with `42P13`
(`CREATE OR REPLACE` cannot change a `RETURNS TABLE` shape) and succeeded after
the fix in `8fe57ed`.

Findings C1-C4, H1-H8, S1, S2 and S5 are closed. S3 and S4 were reported;
S4 is now closed in code and needs one env var set.

Still not verified from a session: there was never database or Vercel access, so
the SQL is verified-by-design. The verification queries at the foot of each
migration are the only evidence.

## All six migrations applied (reported by Bassam, 2026-11-30)
`2026-11-30-security-hardening.sql`, `-30b`, `-30c`, `-30d`, `-30e`, `-30f`.

Closed: C1-C4, H1-H8 (first pass), S1-S2 (second), S5 (third), F1-F7 (fourth),
and the fifth pass's C1-C3 / H1-H14 / M1-M10. Not independently verified — there
was no database access at any point, so the verification queries at the foot of
each migration remain the only evidence.

## Coverage: complete (2026-11-30)
Every directory in the tree has now been read in full, by me or by one of seven
parallel reviewers:

| Surface | Covered by |
|---|---|
| `api/` (12 functions), `lib/` | me, three passes |
| `supabase/*.sql` (~100 files) | reviewer + my four passes |
| `src/components/admin/` (19 files) | reviewer |
| auth + account lifecycle, `src/context/` | reviewer |
| `src/hooks/`, `src/utils/`, `src/lib/`, `src/data/` | reviewer |
| chat / messaging / media / comments / social / editor | reviewer |
| remaining `src/pages/` (14 files) | reviewer |
| remaining `src/components/` + settings/bookmarks/analytics/notifications/tags/effects | reviewer |
| `src/components/ui/` (50 shadcn primitives) | me — one dead sink (`chart.tsx`), one `<img src>`/`<video src>`, no finding |
| `public/`, `bin/`, root configs, deps, git history, headers | me |

Last thread closed: `AsciiLightbox` passes an attachment url to `MusicEmbed`,
and `MusicEmbed` never puts the `url` prop in an iframe `src` — every branch
regex-extracts an id, and the one Apple path that used `metadata.embed_url` now
goes through `isSafeMusicUrl`. No finding.

Seven migrations applied: `2026-11-30` through `-30g`.
Totals: 4 critical + 8 high (pass 1), 2 (pass 2), 1 (pass 3), 7 (pass 4),
3 critical + 14 high + 10 medium (pass 5), 4 (pass 6). 20 -> 0 production
dependency advisories. 32 -> 62 tests. CI gate added and self-tested.

## Still open

### Needs the Vercel dashboard
1. **Set `GIPHY_API_KEY`, delete `VITE_GIPHY_API_KEY`.** Not yet confirmed done.
   The GIF pickers call `/api/giphy`, which 500s until it exists.
2. **Rotate the Supabase service-role key and the Resend key.**
3. Consider Vercel WAF / BotID in front of the public API routes.

### Needs a browser
4. **Smoke-test**: an anonymous post (exercises `guest_self_upsert` and
   server-side identity), a few route changes (react-router 7 has never been
   clicked through), the GIF picker, and the admin panel — `-30f` revokes
   `PUBLIC EXECUTE` schema-wide, so that is where breakage would surface.

### Decisions, each documented in the relevant migration footer
5. **The IP salt is committed to this repo** (`'sin-city-secure-salt-v1'` in
   `secure-ip-handling.sql:98`). Revoking `generate_ip_fingerprint` stops new
   lookups but does not un-leak the hashes already stored — every historical
   `ip_hash` / `ip_fingerprint` is plaintext-equivalent to anyone who read the
   source. Needs a salt rotation plus a re-hash, or explicit acceptance.
6. **`get_request_ip()` takes the FIRST X-Forwarded-For entry**, which a client
   can prepend. `enforce_ip_block()` is a BEFORE INSERT trigger on posts and
   comments that tests `is_ip_blocked(get_request_ip())`, so IP bans are
   bypassable with one request header. The fix is to take the last entry, but
   the correct index depends on the edge topology — confirm before changing.
7. **Admin MFA is enforced only in React.** One-line fix in the header of
   `-30e`; not applied because it locks out any admin not yet enrolled.
8. **`search_posts` does not filter `is_registered_only`**, so
   `search_posts('')` returns the full content of every registered-only post to
   an anonymous caller. Needs a predicate added to the body.
9. **`get_popular_posts(integer)` / `get_trending_posts(integer)`** filter only
   `draft`, leaking hidden and soft-deleted titles. Correct zero-argument
   overloads exist in `fix-missing-rpc-functions.sql`; drop the integer ones.
10. **Three files drop every policy on their table when re-run**:
    `notifications-setup.sql`, `fix-avatars.sql`, `create-site-settings.sql`.
    Re-running any of them silently reverts this work. They need banners.
11. **`api/` is at 12 of 12 functions.** `api/ascii.ts` is spending a slot on a
    path that cannot succeed — `bin/` holds only a `.keep` saying the jp2a
    binary should go there, so the endpoint always returns `fallback: true` and
    AsciiTools uses its client-side converter. That is the slot to reclaim if
    the Giphy proxy's cost matters; left alone because the `.keep` implies the
    binary is still intended.

### Old-post claiming
12. Stopped with S5. It rode on `log_guest_security_with_claim`, which the client
    called but which is not defined anywhere in this repo, so its logic could
    not be ported. Needs rebuilding server-side if the behaviour is wanted.
