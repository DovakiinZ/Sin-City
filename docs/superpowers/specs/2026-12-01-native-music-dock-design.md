---
type: decision
date: 2026-12-01
project: Sin-City
status: active
tags: [music, player, dock, youtube, spotify, csp, architecture]
---

# Native music dock — design

Replace the music **redirects** with a persistent player docked to the bottom of
the viewport, driving both Spotify and YouTube rows from one set of controls.

## The problem, precisely

Three surfaces handle music today and two of them lie to the user:

| Surface | File | Behaviour |
|---|---|---|
| "HEAR THIS" sidebar | `src/components/HearThisButton.tsx` | Play / Next / Prev each call `window.open(song.url)`. Pause only flips a boolean — nothing is playing in-page to pause. |
| Terminal mood commands | `src/components/TerminalCommand.tsx:166` `playMoodMusic()` | `window.location.href = song.url` — navigates the tab off the site. |
| Music attached to posts | `src/components/MusicEmbed.tsx` | Already plays inline in an iframe. Works; not the problem. |

So the sidebar has transport controls that cannot transport, and the terminal
loses the user's session context entirely. Posts are fine.

## Decision

Build a **bottom-docked player** on two embed SDKs behind one interface:

- **YouTube IFrame Player API** for `YouTube Music` rows.
- **Spotify Embed iFrame API** for `Spotify` rows.

Self-hosted audio was considered and rejected for now: it requires audio files
the project does not have, plus storage and schema work. The adapter boundary
below means adding it later is one new file, not a rewrite.

### Correction to an earlier assumption

An earlier draft of this design claimed a Spotify iframe exposes no JavaScript
API, and concluded half the catalog could never have working controls. **That is
false.** Spotify publishes an Embed iFrame API:

- Script: `https://open.spotify.com/embed/iframe-api/v1`
- Entry: `window.onSpotifyIframeApiReady(IFrameAPI)` →
  `IFrameAPI.createController(el, { uri }, cb)`
- Controller: `play()`, `pause()`, `resume()`, `togglePlay()`, `restart()`,
  `seek(seconds)`, `loadUri()`, `loadEntity(uriOrUrl, preferVideo, startAt)`,
  `destroy()`
- Events: `ready`, `playback_started`, `playback_update`

One transport can therefore drive both platforms, and the two-mode UI the
earlier draft warned about is avoidable. This design assumes the corrected facts.

## Architecture

```
App.tsx
└── VpnGuard
    └── PlayerProvider                  ← state lives here, above the router
        ├── PageTransition → Routes     ← pages mount and unmount freely
        ├── QuickCreateButton
        └── MusicDock                   ← mounted ONCE, sibling of the router
```

`MusicDock` is a sibling of `<PageTransition>`, exactly where
`QuickCreateButton` already sits. This is the load-bearing decision: mount the
dock inside a page component and every route change tears playback down.

### Files

| Path | Responsibility |
|---|---|
| `src/context/PlayerContext.tsx` | Single source of truth: queue, index, status, position, duration, volume. Exposes `play / pause / toggle / next / prev / stop / seek / setVolume / loadQueue / playTrack`. Follows the existing `AuthContext` / `ThemeContext` convention. |
| `src/lib/player/types.ts` | The `PlayerEngine` interface both adapters implement, plus `PlayerTrack`. |
| `src/lib/player/resolve.ts` | **Pure.** `resolveEngine(url)` → `'youtube' \| 'spotify' \| null`; `youTubeVideoId(url)`; `spotifyUri(url)`. Validates through `isSafeMusicUrl` first. |
| `src/lib/player/queue.ts` | **Pure.** Queue reducer: next/prev with wraparound, `loadQueue`, `playTrack`, skip-on-error. |
| `src/lib/player/youtubeEngine.ts` | Adapter over the YouTube IFrame API. |
| `src/lib/player/spotifyEngine.ts` | Adapter over the Spotify Embed iFrame API. |
| `src/components/player/MusicDock.tsx` | Dock UI: collapsed bar + expandable drawer. |
| `src/components/player/DockStage.tsx` | Holds both engine containers; shows the active one. |

The two pure modules are where the logic lives and where the tests go. The
adapters stay deliberately thin, because an SDK wrapper cannot be unit tested
without a browser — so the untested surface must be as small as possible.

### Why an engine interface rather than branching in the dock

The dock must never know which platform is playing. Everything platform-specific
(video id extraction, SDK lifecycle, event shapes, polling vs. events) sits
behind `PlayerEngine`. Consequences:

- Adding self-hosted audio later = one new adapter, no UI change.
- The dock's tests don't need either SDK.
- Only one engine is active at a time; switching platform pauses and unloads the
  other.

```ts
interface PlayerEngine {
  id: 'youtube' | 'spotify';
  /** Declares capability so the dock disables controls instead of pretending. */
  readonly supportsVolume: boolean;
  mount(container: HTMLElement): Promise<void>;
  load(track: PlayerTrack, autoplay: boolean): Promise<void>;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  setVolume(pct: number): void;
  destroy(): void;
  on(evt: 'ready' | 'state' | 'progress' | 'ended' | 'error',
     cb: (payload: unknown) => void): void;
}
```

The dock reads `supportsVolume` and disables the slider when it is false, rather
than calling a method that silently does nothing. Same rule for any future
capability gap: declare it, don't fake it.

## Dock UI

**Collapsed bar, 78px**, three columns:

- Left — artwork/glyph, title, artist, platform badge. An animated EQ replaces
  the glyph while playing.
- Centre — `|< ▶ >| ■` and a block-character scrub bar (`▓▓▓░░░`) with
  current/duration, `tabular-nums`.
- Right — active engine label, volume, EXPAND.

**Drawer** (expands upward) holds the engine stage and the queue.

Styling comes from the existing ASCII system — `ascii-box`, `ascii-highlight`,
`ascii-dim`, `ascii-border` in `src/index.css`. No new palette. All six themes
inherit automatically because the dock uses the CSS variables, not literals.

Mobile (<860px): the bar stacks to ~126px; `body` gains bottom padding equal to
the dock height so the feed never hides under it.

### The YouTube video constraint

Audio-only YouTube playback violates YouTube's terms, so the 16:9 frame must
remain visible while a YouTube track plays. Resolution:

- Starting a YouTube track **auto-opens the drawer**.
- COLLAPSE is **disabled** while a YouTube track is playing, with a title
  attribute explaining why.
- Spotify rows use an 80px embed and collapse freely.

This is a real cost of the chosen engine and is accepted deliberately rather
than worked around.

## Changes to existing files

| File | Change |
|---|---|
| `src/App.tsx` | Wrap in `PlayerProvider`; mount `<MusicDock />` beside `QuickCreateButton`. |
| `src/components/HearThisButton.tsx` | Drop `window.open` and all local playback state. Becomes a thin control that calls `loadQueue(rows)` / `playTrack(i)` on the context. Keeps the Live-listeners modal. |
| `src/components/TerminalCommand.tsx` | `playMoodMusic()` stops navigating. Queries `music_links` by mood as it does now, then hands the rows to the dock and prints one line. |
| `src/components/MusicEmbed.tsx` | Gains a "send to dock" action so a post can hand its track over instead of spawning a rival player. The existing inline iframe stays — not in scope to remove. |
| `src/lib/safeUrl.ts` | Unchanged. It already allowlists exactly the right hosts. |
| `vercel.json` | `script-src` gains `https://www.youtube.com https://open.spotify.com`. |

No new serverless function. `api/` stays at 12/12 — nothing here is
server-side.

## Security

The 2026-11-30 audit constrains this work:

1. **CSP** — `script-src` must admit both SDK hosts. `frame-src` already permits
   `open.spotify.com`, `www.youtube.com`, `www.youtube-nocookie.com`;
   `connect-src` already permits `open.spotify.com`. Verified against
   `scripts/security-invariants.mjs:153-170`: that check only fails on
   `'unsafe-inline'` in `script-src` and on a missing `frame-ancestors 'none'`,
   so adding two HTTPS hosts keeps `npm run check:security` green. Widening
   `script-src` is still a real increase in surface and is the main security
   cost of this design.
2. **Every URL passes `isSafeMusicUrl` before it reaches an engine.**
   `music_links.url` is attacker-influenced stored data (see
   `supabase/2026-11-30g`, item G1). The existing guards sit at the
   `window.open` / `location.href` sinks; when those sinks are deleted the guard
   must move to `resolveEngine()`, which is the new single entry point. An
   unresolvable or disallowed URL is skipped, never loaded.
3. The DB-side protections stay as they are: admin-only INSERT on `music_links`
   plus the `music_links_url_allowlist` CHECK constraint.
4. No abuse signal, IP, or identity data goes near this feature.

## Error handling

- **YouTube refuses to embed** (`onError`) — log one line, auto-advance. The
  commonest real-world failure; the queue must not stall on it.
- **SDK script blocked or fails to load** — the dock renders disabled with a
  one-line explanation rather than throwing. Both engines load lazily on first
  play, not at app boot, so a blocked SDK never delays startup.
- **Unresolvable URL** — skipped with a console warning; the row stays in the
  queue but is marked unplayable.
- **iOS autoplay refusal** — a track change needs a fresh gesture; the dock
  reflects paused state rather than claiming to play.
- **Empty catalog** — the dock hides itself entirely rather than showing dead
  controls.

## Testing

Vitest, in `tests/`, against the pure modules:

- `tests/player-resolve.test.ts` — `resolveEngine` for every URL shape in the
  seed data plus `intl-` Spotify paths, `youtu.be`, `music.youtube.com`,
  `/embed/`; rejects `javascript:`, a non-allowlisted host, and a host-confusion
  attempt like `open.spotify.com.evil.tld`. Asserts id/URI extraction.
- `tests/player-queue.test.ts` — next/prev wraparound, `loadQueue` resets
  index, `playTrack` out of range, skip-on-error advancing past an unplayable
  row without looping forever on an all-unplayable queue.

Not unit tested: the two SDK adapters and the dock's DOM. Those get the browser
smoke test below. This is why the adapters are thin.

Then: `npm run verify` (security invariants, api typecheck, tests, build) and
`npx tsc -p tsconfig.app.json --noEmit` for the new files only, since the app
has pre-existing unrelated type errors.

### Browser smoke test (required — cannot be covered by unit tests)

1. Play a YouTube row; confirm the drawer opens and COLLAPSE is disabled.
2. Play a Spotify row; confirm the dock transport drives it and collapse works.
3. Switch between a SP and a YT row mid-playback; confirm the other engine stops.
4. Navigate between routes while playing; confirm playback continues.
5. Run a mood command in the terminal; confirm no navigation occurs.
6. Confirm no CSP violations in the console.

## Open items — to verify, not to guess

1. **Spotify preview length for unauthenticated listeners.** Spotify's docs do
   not state it. Must be checked empirically before any UI copy promises full
   tracks. If it is a preview, the dock should label Spotify rows accordingly.
2. **Spotify Embed API volume.** `setVolume` does not appear in the documented
   controller methods. If it genuinely isn't supported, the volume slider must
   disable on Spotify tracks rather than silently do nothing.
3. **`playback_update` payload shape** (position/duration units) — read off the
   real event before wiring progress, rather than assuming milliseconds.

Each of these is a behaviour the design must adapt to, not a blocker: the
fallback in every case is a disabled control plus honest labelling.

## Explicitly out of scope

- Self-hosted audio uploads, an audio MIME allowlist on the `media` bucket, and
  a `tracks` table. Deferred, not rejected — the adapter boundary preserves it.
- A real audio spectrum analyser. **Not possible on this engine**: Web Audio
  cannot read a cross-origin iframe. Dropped from the design rather than faked
  with a random-number animation.
- Removing the inline embeds from posts.
- Shared/synced listening between visitors.
- Replacing the Live-listeners modal or `useSpotifyPresence`.
