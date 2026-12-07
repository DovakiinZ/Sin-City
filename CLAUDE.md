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
- **Music plays in a bottom dock, never by redirect.** `PlayerProvider`
  (`src/context/PlayerContext.tsx`) owns queue and transport state and is
  mounted above `<Routes>`; `MusicDock`
  (`src/components/player/MusicDock.tsx`) is a sibling of `<PageTransition>`
  in `App.tsx`. **Mounting it inside a page component would tear down playback
  on every route change** — that is the one decision here that is expensive to
  get wrong. Two SDK adapters (`src/lib/player/youtubeEngine.ts`,
  `spotifyEngine.ts`) sit behind the `PlayerEngine` interface, so the dock
  never knows which platform is playing and a third source (self-hosted audio)
  is a new adapter rather than a rewrite. All testable logic lives in
  `src/lib/player/resolve.ts` and `queue.ts` (69 unit tests); the adapters are
  deliberately thin because an SDK wrapper cannot be unit tested.
  Design: `docs/superpowers/specs/2026-12-01-native-music-dock-design.md`.
- **Radio mode is a shuffle bag in `queue.ts`, not a recommendation API.**
  `QueueState` carries `radio`, `catalogue` (the reseed pool) and `bag`
  (shuffled ids not yet served this cycle); `advanceRadio()` is the single
  entry point the provider calls to move forward and is exactly `nextIndex`
  when radio is off, so there is one path through `PlayerContext`, not a
  branch. Two bounds matter and both have tests: `topUp()` refills the bag at
  most **once per call**, so a catalogue of entirely unplayable tracks returns
  unchanged instead of spinning, and `RADIO_HISTORY` caps played history so a
  long session cannot grow the drawer's list without limit. `RADIO` is an
  explicit toggle remembered in `localStorage`, **disabled when
  `catalogue` is empty** — a post embed carries one track and no catalogue, so
  radio there would be a dead control. `Math.random()` is fine for the
  shuffle: the H5 check in `scripts/security-invariants.mjs` scans only `api/`
  and `lib/` and only when `otp`/`token`/`secret` is in the same file.
  Design: `docs/superpowers/specs/2026-12-04-radio-mode-and-vinyl-design.md`.
- **The dock arrives collapsed, and its identity row IS the collapsed strip.**
  `collapsed` lives in `PlayerContext` (starts `true`, deliberately **not**
  persisted — a radio can autostart on a returning listener's first tap, so an
  "expanded" memory would hand back the exact complaint it was added to fix).
  The strip is not a second, smaller rendering of the bar: it is the bar's
  first row, and only the rows *below* it are conditionally rendered. That is
  load-bearing — the YouTube frame sits in that row, so collapsing can never
  hide a playing video and turn it into audio-only playback. Neither engine
  container is in the part that unmounts (YouTube is in the identity row,
  Spotify in the drawer, which is clipped to 0 height rather than unmounted).
  `setCollapsed(true)` closes the drawer with it, and the drawer's own toggle
  is labelled `QUEUE ▾/▴` now that the dock-level chevron owns EXPAND.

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
10. **`resolveEngine()` (`src/lib/player/resolve.ts`) is the only entry point
    from a stored music URL into playback,** and it calls `isSafeMusicUrl()`
    itself. `music_links.url` is attacker-influenced stored data — before
    `2026-11-30g` any logged-in account could write it. Never hand a stored URL
    to an engine, an iframe `src`, or a navigation without going through it.
    The guards that used to sit on the `window.open` / `location.href` sinks
    were deleted along with those sinks precisely because a per-call-site guard
    can be forgotten. The CSP admits `https://www.youtube.com` and
    `https://open.spotify.com` in `script-src` solely for these two SDKs.
11. **No third-party API key may be `VITE_`-prefixed.** Anything `VITE_` is
    inlined into the browser bundle and is therefore public. Proxy it through a
    function instead — `/api/giphy` is the pattern.
12. **CSP ships from `vercel.json` with no `'unsafe-inline'` in `script-src`.**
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
- A YouTube embed must stay visible while it plays — audio-only breaks
  YouTube's terms. **The dock satisfies this by keeping the YouTube frame in
  the bar, not in the drawer**, so the frame is on screen whenever it plays and
  the drawer stays free to collapse. The earlier `videoLocked` approach
  (force-open the drawer, disable COLLAPSE) was removed with the drawer rework;
  do not reintroduce drawer forcing. Spotify's embed has no such constraint.
- **`position: fixed` does not inherit the body's safe-area padding.**
  `body` carries `padding-bottom: var(--safe-area-inset-bottom)`, but the dock
  is fixed and laid out against the viewport, so it ignored it entirely and its
  bottom row — the transport buttons — sat under the iOS home indicator and
  could not be tapped. `.dock-crt` now sets that padding itself. Any new fixed
  bottom-anchored UI must do the same.
- **Dock controls carry `.dock-ctl`, widened to 44px under
  `@media (pointer: coarse)`.** A 14px icon in `p-1.5` is a ~26px target; that
  was the other half of "buttons aren't clickable on mobile". Add the class to
  any new dock control.
- **Radio autostart is gesture-bound by necessity, not by choice.**
  `src/components/player/RadioAutostart.tsx` (mounted beside `MusicDock` in
  `App.tsx`, renders nothing) starts a radio on a returning listener's **first
  interaction with the page** — browsers refuse unmuted playback outside a
  gesture and muting is no escape, since Spotify exposes no volume control.
  Two details are load-bearing: **the catalogue is fetched up front, never
  inside the gesture handler** (awaiting a query there spends the gesture and
  the engine refuses to start), and the effect **depends on nothing and reads
  the player through a ref** — listing `player` would re-run it several times a
  second, because the provider's value changes on every progress tick. Armed
  only when `storedRadio()` is `true`, so a first-time reader triggers no query
  and hears nothing. `loadQueue` writes that preference on the first radio a
  listener actually gets (a `true` only — storing `false` for a post embed
  would disarm them permanently).
- **Mute is volume 0, and dies on the same rock as the volume slider.**
  Neither SDK has a mute method, so `toggleMute()` sets engine volume to 0 and
  keeps the chosen level in `volume` for unmute to restore. Spotify's
  `supportsVolume: false` therefore disables the mute button too — a
  cross-origin iframe cannot be silenced from outside it. Moving the slider
  lifts mute rather than doing nothing.
- **Bulk song import already exists**: Admin → Music Manager → "Bulk"
  (`src/components/admin/BulkMusicImport.tsx`). It regex-scans pasted text for
  URLs and validates each through `validateMusicUrl`. Known weakness: it sets
  no title, so imports land as `"<platform> Song"` unless edited in the
  preview — real titles would need oEmbed hosts in the CSP `connect-src`.
- **Mobile browsers refuse the dock's autoplay, and that is not fixable.**
  `activate()` calls `load(track, true)` after awaiting the SDK's script and
  ready event, so the user's gesture is long gone and the engine may never
  start and never report a state. `AUTOPLAY_GRACE_MS` in `PlayerContext` arms a
  watchdog that drops `'loading'` to `'paused'` after 3s, so PLAY becomes
  pressable instead of the dock hanging on "loading" forever. **The watchdog
  only ever overwrites `'loading'`**, so a late state event still wins. Do not
  "fix" mobile autoplay by muting the engine — that trades a dead dock for
  silent playback.
- **An async completion callback must be awaited by the component that shows
  the busy state.** `ImageCropperModal.handleSave` used to call
  `onCropComplete(blob)` fire-and-forget while the consumer uploaded, so
  `processing` cleared immediately, the modal stayed open over the composer's
  own spinner, and a second tap on a slow connection uploaded the same crop
  twice — the duplicated-photo bug. The prop is now
  `(blob) => void | Promise<void>`, it is awaited, and a `savingRef` guards
  re-entry because two taps in one frame both read the pre-render `processing`
  state. This pattern applies to every modal that triggers an upload.
- **CSS variables do not substitute in SVG presentation attributes.**
  `fill="var(--ascii-bg)"` silently fails; the vinyl's colours therefore live
  in `.dock-vinyl-*` rules in `src/index.css`, not on the elements. Applies to
  any future SVG that needs a palette token.
- **A real audio spectrum is impossible for both engines.** Web Audio cannot
  read a cross-origin iframe, so there is no visualiser. Don't add one that
  fakes it with random numbers; it was considered and deliberately dropped.
- **The music dock is browser-verified for playback** (2026-12-01): Spotify and
  YouTube both play in the dock with no redirect. Not yet checked: whether
  playback survives a route change, that only one engine sounds at a time, and
  the console for CSP violations — see Task 11 Step 3 of the plan. All three
  SDK unknowns are now settled:
  1. ~~**Spotify preview length**~~ — **RESOLVED: ~30s preview** when no
     Spotify session exists in the browser. Observed live: the embed renders
     its own "Preview" chip and reports a 29s duration. The dock shows a
     PREVIEW tag for Spotify rows so the UI does not promise full tracks.
     Logging in to Spotify in the same browser is what unlocks them.
  2. ~~**Spotify volume**~~ — **RESOLVED: no volume method exists.** Confirmed
     against Spotify's controller reference. `supportsVolume` is `false` and
     the dock disables its slider with an explanatory tooltip, rather than
     calling a method that silently does nothing.
  3. ~~**`playback_update` units**~~ — **RESOLVED: milliseconds.** Confirmed by
     a live bug, not by assumption: the first implementation sniffed the unit
     per value against a 10000 threshold, which could only produce the observed
     auto-skip if `duration` exceeded 10000 — i.e. ms. Normalisation now lives
     in `src/lib/player/progress.ts`, where the unit is declared by the engine
     and applied to the whole payload. **Never scale two fields of one progress
     payload independently.**
  The 7-point smoke test is in
  `docs/superpowers/plans/2026-12-01-native-music-dock.md`, Task 11.
- **Track titles can be Arabic**, so every title in the dock carries
  `dir="auto"`. Without it, RTL titles mangle their punctuation and numerals —
  `12 اغسطس` renders wrongly. Apply it to any new surface that prints a title.
