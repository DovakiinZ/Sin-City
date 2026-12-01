# Native Music Dock Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the music redirects (`window.open` / `location.href`) with a persistent player docked to the bottom of the viewport that drives both Spotify and YouTube rows from one set of controls.

**Architecture:** A `PlayerProvider` holds all playback state above the router; a `MusicDock` mounts once as a sibling of `<PageTransition>` so route changes never tear down playback. Two SDK adapters (YouTube IFrame API, Spotify Embed iFrame API) sit behind one `PlayerEngine` interface, so the dock never knows which platform is playing. All testable logic is concentrated in two pure modules; the adapters stay thin because an SDK wrapper cannot be unit tested.

**Tech Stack:** Vite + React 18 + TypeScript, Tailwind, Vitest, Supabase JS. No new dependencies. No new serverless function.

**Spec:** `docs/superpowers/specs/2026-12-01-native-music-dock-design.md`

## Global Constraints

- **No new file under `api/`.** `api/` is at 12 of 12 functions on the Hobby plan; a 13th fails the build. Nothing in this plan is server-side.
- **Tests import by relative path, never `@/`.** `vitest.config.ts` defines no path alias. Use `../src/lib/player/resolve`, not `@/lib/player/resolve`.
- **Every music URL must pass `isSafeMusicUrl()` from `src/lib/safeUrl.ts` before it reaches an engine.** `music_links.url` is attacker-influenced stored data (`supabase/2026-11-30g-music-links-and-author-delete.sql`, item G1). `resolveEngine()` is the single entry point and does this check itself.
- **Do not add `'unsafe-inline'` to `script-src` and do not remove `frame-ancestors 'none'`.** `scripts/security-invariants.mjs:153-170` fails the build on either.
- **Reuse `extractYouTubeVideoId` from `src/utils/youtube.ts:15`.** Do not write a second YouTube ID parser.
- **Styling uses the existing ASCII classes only** — `ascii-box`, `ascii-highlight`, `ascii-dim`, `ascii-text`, `ascii-nav-link`, and the CSS variables `--ascii-border` / `--ascii-highlight` / `--ascii-dim` from `src/index.css`. No new colour literals, so all six themes keep working.
- **Typecheck new files with** `npx tsc -p tsconfig.app.json --noEmit` and read only errors in files you touched — the app has pre-existing unrelated type errors.
- **Do not run `git push`.** Commit locally only.

---

### Task 1: Pure URL resolution

Turns a stored `music_links.url` into an engine choice plus a platform-native identifier, refusing anything the allowlist rejects. This is the security chokepoint for the whole feature.

**Files:**
- Create: `src/lib/player/types.ts`
- Create: `src/lib/player/resolve.ts`
- Test: `tests/player-resolve.test.ts`

**Interfaces:**
- Consumes: `isSafeMusicUrl` from `src/lib/safeUrl.ts`; `extractYouTubeVideoId` from `src/utils/youtube.ts`.
- Produces:
  - `type EngineId = 'youtube' | 'spotify'`
  - `interface PlayerTrack { id: string; title: string; artist?: string; platform: 'Spotify' | 'YouTube Music'; url: string }`
  - `interface PlayerEngine` (full signature below — Tasks 3, 4, 5, 6 all depend on it)
  - `resolveEngine(url: unknown): EngineId | null`
  - `spotifyUri(url: string): string | null`
  - `youTubeVideoId(url: string): string | null`

- [ ] **Step 1: Write the failing test**

Create `tests/player-resolve.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { resolveEngine, spotifyUri, youTubeVideoId } from '../src/lib/player/resolve';

/**
 * music_links.url is a stored value that, before 2026-11-30g, any logged-in
 * account could write. It now ends up in an SDK load call instead of
 * location.href, so resolveEngine is the one place that decides whether a
 * stored string is safe to act on at all.
 */
describe('resolveEngine — the seed catalogue', () => {
  it('routes Spotify track links to the spotify engine', () => {
    expect(resolveEngine('https://open.spotify.com/track/3n3Ppam7vgaVa1iaRUc9Lp')).toBe('spotify');
  });

  it('routes music.youtube.com watch links to the youtube engine', () => {
    expect(resolveEngine('https://music.youtube.com/watch?v=fJ9rUzIMcZQ')).toBe('youtube');
  });

  it('routes youtu.be short links to the youtube engine', () => {
    expect(resolveEngine('https://youtu.be/fJ9rUzIMcZQ')).toBe('youtube');
  });

  it('routes www.youtube.com watch links to the youtube engine', () => {
    expect(resolveEngine('https://www.youtube.com/watch?v=kJQP7kiw5Fk')).toBe('youtube');
  });

  it('handles Spotify intl- path prefixes', () => {
    expect(resolveEngine('https://open.spotify.com/intl-pt/track/0VjIjW4GlUZAMYd2vXMi3b')).toBe('spotify');
  });
});

describe('resolveEngine — refusals', () => {
  it('refuses javascript: URLs', () => {
    expect(resolveEngine('javascript:alert(1)')).toBeNull();
  });

  it('refuses http:// even on an allowlisted host', () => {
    expect(resolveEngine('http://open.spotify.com/track/3n3Ppam7vgaVa1iaRUc9Lp')).toBeNull();
  });

  it('refuses host-confusion suffixes', () => {
    expect(resolveEngine('https://open.spotify.com.evil.tld/track/3n3Ppam7vgaVa1iaRUc9Lp')).toBeNull();
  });

  it('refuses a non-allowlisted host', () => {
    expect(resolveEngine('https://evil.tld/track/3n3Ppam7vgaVa1iaRUc9Lp')).toBeNull();
  });

  it('refuses Apple Music — allowlisted for embeds but no SDK adapter exists', () => {
    expect(resolveEngine('https://music.apple.com/us/album/x/123')).toBeNull();
  });

  it('refuses an allowlisted host with no extractable id', () => {
    expect(resolveEngine('https://open.spotify.com/')).toBeNull();
    expect(resolveEngine('https://www.youtube.com/feed/trending')).toBeNull();
  });

  it('refuses non-strings and empty input', () => {
    expect(resolveEngine(null)).toBeNull();
    expect(resolveEngine(undefined)).toBeNull();
    expect(resolveEngine(42)).toBeNull();
    expect(resolveEngine('')).toBeNull();
  });
});

describe('spotifyUri', () => {
  it('builds a track URI', () => {
    expect(spotifyUri('https://open.spotify.com/track/3n3Ppam7vgaVa1iaRUc9Lp'))
      .toBe('spotify:track:3n3Ppam7vgaVa1iaRUc9Lp');
  });

  it('builds an album URI and ignores query strings', () => {
    expect(spotifyUri('https://open.spotify.com/album/1DFixLWuPkv3KT3TnV35m3?si=abc'))
      .toBe('spotify:album:1DFixLWuPkv3KT3TnV35m3');
  });

  it('survives an intl- prefix', () => {
    expect(spotifyUri('https://open.spotify.com/intl-de/track/0VjIjW4GlUZAMYd2vXMi3b'))
      .toBe('spotify:track:0VjIjW4GlUZAMYd2vXMi3b');
  });

  it('rejects an unknown entity type', () => {
    expect(spotifyUri('https://open.spotify.com/user/someone')).toBeNull();
  });

  it('rejects a path-traversal id', () => {
    expect(spotifyUri('https://open.spotify.com/track/..%2F..%2Fetc')).toBeNull();
  });

  it('rejects a non-Spotify host', () => {
    expect(spotifyUri('https://music.youtube.com/watch?v=fJ9rUzIMcZQ')).toBeNull();
  });
});

describe('youTubeVideoId', () => {
  it('reads the v parameter', () => {
    expect(youTubeVideoId('https://music.youtube.com/watch?v=fJ9rUzIMcZQ')).toBe('fJ9rUzIMcZQ');
  });

  it('reads a youtu.be path', () => {
    expect(youTubeVideoId('https://youtu.be/kJQP7kiw5Fk')).toBe('kJQP7kiw5Fk');
  });

  it('rejects a disallowed host even if it looks like a watch URL', () => {
    expect(youTubeVideoId('https://evil.tld/watch?v=fJ9rUzIMcZQ')).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/player-resolve.test.ts`
Expected: FAIL — `Failed to resolve import "../src/lib/player/resolve"`.

- [ ] **Step 3: Write the types**

Create `src/lib/player/types.ts`:

```ts
export type EngineId = 'youtube' | 'spotify';

/** A row from music_links, normalised for playback. */
export interface PlayerTrack {
  id: string;
  title: string;
  artist?: string;
  platform: 'Spotify' | 'YouTube Music';
  url: string;
}

export type EngineEvent = 'ready' | 'state' | 'progress' | 'ended' | 'error';

export interface EngineStatePayload {
  playing: boolean;
}

export interface EngineProgressPayload {
  /** Seconds. */
  position: number;
  /** Seconds. 0 when the engine has not reported one yet. */
  duration: number;
}

/**
 * The dock talks to this and never to an SDK. Adding a third source later
 * (self-hosted audio) means implementing this interface, not changing the UI.
 */
export interface PlayerEngine {
  readonly id: EngineId;
  /**
   * Declared so the dock can disable a control instead of calling a method
   * that silently does nothing. Spotify's Embed API documents no volume
   * method; see the spec's open items.
   */
  readonly supportsVolume: boolean;
  mount(container: HTMLElement): Promise<void>;
  load(track: PlayerTrack, autoplay: boolean): Promise<void>;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  setVolume(pct: number): void;
  destroy(): void;
  /** Returns an unsubscribe function. */
  on(evt: EngineEvent, cb: (payload?: unknown) => void): () => void;
}
```

- [ ] **Step 4: Write the resolver**

Create `src/lib/player/resolve.ts`:

```ts
import { isSafeMusicUrl } from '../safeUrl';
import { extractYouTubeVideoId } from '../../utils/youtube';
import type { EngineId } from './types';

const YOUTUBE_HOSTS = [
  'music.youtube.com',
  'youtube.com',
  'www.youtube.com',
  'youtu.be',
  'www.youtube-nocookie.com',
];

const SPOTIFY_HOST = 'open.spotify.com';

/** Entity types the Spotify Embed player accepts. */
const SPOTIFY_TYPES = ['track', 'album', 'playlist', 'artist', 'episode', 'show'];

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Builds a spotify: URI from a web URL.
 *
 * The id length is checked loosely (base62, 10-40 chars) rather than pinned to
 * 22: being strict would silently turn a valid row unplayable, while the loose
 * bound still rejects junk, empty segments and traversal attempts.
 */
export function spotifyUri(url: string): string | null {
  if (!isSafeMusicUrl(url)) return null;
  if (hostOf(url) !== SPOTIFY_HOST) return null;

  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }

  const parts = pathname.split('/').filter(Boolean);
  const typeIdx = parts.findIndex((p) => SPOTIFY_TYPES.includes(p.toLowerCase()));
  if (typeIdx === -1) return null;

  const type = parts[typeIdx].toLowerCase();
  const id = parts[typeIdx + 1];
  if (!id || !/^[A-Za-z0-9]{10,40}$/.test(id)) return null;

  return `spotify:${type}:${id}`;
}

/** Host-checked wrapper around the existing extractor. */
export function youTubeVideoId(url: string): string | null {
  if (!isSafeMusicUrl(url)) return null;
  const host = hostOf(url);
  if (!host || !YOUTUBE_HOSTS.includes(host)) return null;
  return extractYouTubeVideoId(url);
}

/**
 * The single entry point from stored data into playback. Returns null for
 * anything that must not be loaded — including Apple Music, which safeUrl
 * allowlists for post embeds but which has no adapter here.
 */
export function resolveEngine(url: unknown): EngineId | null {
  if (!isSafeMusicUrl(url)) return null;
  const raw = url as string;
  const host = hostOf(raw);
  if (!host) return null;
  if (host === SPOTIFY_HOST) return spotifyUri(raw) ? 'spotify' : null;
  if (YOUTUBE_HOSTS.includes(host)) return youTubeVideoId(raw) ? 'youtube' : null;
  return null;
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/player-resolve.test.ts`
Expected: PASS, all cases green.

If `refuses an allowlisted host with no extractable id` fails on the YouTube case, check `extractYouTubeVideoId` — it must return `null` for `/feed/trending`. Do not loosen the test; fix the host check.

- [ ] **Step 6: Commit**

```bash
git add src/lib/player/types.ts src/lib/player/resolve.ts tests/player-resolve.test.ts
git commit -m "feat(player): url resolution and engine types for the music dock"
```

---

### Task 2: Pure queue logic

Advance, retreat and skip-on-error without ever looping forever — including the all-unplayable case, which is the bug this task exists to prevent.

**Files:**
- Create: `src/lib/player/queue.ts`
- Test: `tests/player-queue.test.ts`

**Interfaces:**
- Consumes: `PlayerTrack` from `src/lib/player/types.ts` (Task 1).
- Produces:
  - `interface QueueState { tracks: PlayerTrack[]; index: number; unplayable: string[] }`
  - `loadQueue(tracks: PlayerTrack[], startIndex?: number): QueueState`
  - `markUnplayable(state: QueueState, id: string): QueueState`
  - `isPlayable(state: QueueState, index: number): boolean`
  - `nextIndex(state: QueueState): number`
  - `prevIndex(state: QueueState): number`
  - `playableCount(state: QueueState): number`
  - `currentTrack(state: QueueState): PlayerTrack | null`

- [ ] **Step 1: Write the failing test**

Create `tests/player-queue.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import {
  loadQueue, markUnplayable, isPlayable,
  nextIndex, prevIndex, playableCount, currentTrack,
} from '../src/lib/player/queue';
import type { PlayerTrack } from '../src/lib/player/types';

const t = (id: string): PlayerTrack => ({
  id, title: `Track ${id}`, platform: 'YouTube Music',
  url: `https://music.youtube.com/watch?v=fJ9rUzIMcZQ`,
});

const three = [t('a'), t('b'), t('c')];

describe('loadQueue', () => {
  it('starts at index 0', () => {
    expect(loadQueue(three).index).toBe(0);
  });

  it('honours an explicit start index', () => {
    expect(loadQueue(three, 2).index).toBe(2);
  });

  it('clamps an out-of-range start index', () => {
    expect(loadQueue(three, 99).index).toBe(2);
    expect(loadQueue(three, -5).index).toBe(0);
  });

  it('reports index -1 for an empty queue', () => {
    expect(loadQueue([]).index).toBe(-1);
    expect(currentTrack(loadQueue([]))).toBeNull();
  });

  it('starts with nothing marked unplayable', () => {
    expect(loadQueue(three).unplayable).toEqual([]);
  });
});

describe('nextIndex / prevIndex', () => {
  it('advances by one', () => {
    expect(nextIndex(loadQueue(three, 0))).toBe(1);
  });

  it('wraps forward past the end', () => {
    expect(nextIndex(loadQueue(three, 2))).toBe(0);
  });

  it('wraps backward past the start', () => {
    expect(prevIndex(loadQueue(three, 0))).toBe(2);
  });

  it('retreats by one', () => {
    expect(prevIndex(loadQueue(three, 2))).toBe(1);
  });

  it('returns -1 for an empty queue', () => {
    expect(nextIndex(loadQueue([]))).toBe(-1);
    expect(prevIndex(loadQueue([]))).toBe(-1);
  });

  it('selects index 0 when nothing is selected yet', () => {
    expect(nextIndex({ tracks: three, index: -1, unplayable: [] })).toBe(0);
  });
});

describe('skip-on-error', () => {
  it('skips a single unplayable track going forward', () => {
    const s = markUnplayable(loadQueue(three, 0), 'b');
    expect(nextIndex(s)).toBe(2);
  });

  it('skips a single unplayable track going backward', () => {
    const s = markUnplayable(loadQueue(three, 2), 'b');
    expect(prevIndex(s)).toBe(0);
  });

  it('skips consecutive unplayable tracks', () => {
    let s = loadQueue([t('a'), t('b'), t('c'), t('d')], 0);
    s = markUnplayable(s, 'b');
    s = markUnplayable(s, 'c');
    expect(nextIndex(s)).toBe(3);
  });

  it('terminates and returns -1 when every track is unplayable', () => {
    let s = loadQueue(three, 0);
    s = markUnplayable(s, 'a');
    s = markUnplayable(s, 'b');
    s = markUnplayable(s, 'c');
    expect(nextIndex(s)).toBe(-1);
    expect(prevIndex(s)).toBe(-1);
    expect(playableCount(s)).toBe(0);
  });

  it('returns the only playable track from anywhere', () => {
    let s = loadQueue(three, 1);
    s = markUnplayable(s, 'a');
    s = markUnplayable(s, 'b');
    expect(nextIndex(s)).toBe(2);
  });

  it('does not duplicate an id already marked', () => {
    const s = markUnplayable(markUnplayable(loadQueue(three), 'b'), 'b');
    expect(s.unplayable).toEqual(['b']);
  });

  it('does not mutate the input state', () => {
    const before = loadQueue(three);
    markUnplayable(before, 'b');
    expect(before.unplayable).toEqual([]);
  });

  it('reports playability by index', () => {
    const s = markUnplayable(loadQueue(three), 'b');
    expect(isPlayable(s, 0)).toBe(true);
    expect(isPlayable(s, 1)).toBe(false);
    expect(isPlayable(s, 9)).toBe(false);
  });
});

describe('currentTrack', () => {
  it('returns the selected track', () => {
    expect(currentTrack(loadQueue(three, 1))?.id).toBe('b');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/player-queue.test.ts`
Expected: FAIL — `Failed to resolve import "../src/lib/player/queue"`.

- [ ] **Step 3: Write the implementation**

Create `src/lib/player/queue.ts`:

```ts
import type { PlayerTrack } from './types';

export interface QueueState {
  tracks: PlayerTrack[];
  /** -1 when nothing is selected (empty queue, or all tracks unplayable). */
  index: number;
  /** Track ids an engine refused to play. */
  unplayable: string[];
}

export function loadQueue(tracks: PlayerTrack[], startIndex = 0): QueueState {
  const index =
    tracks.length === 0 ? -1 : Math.min(Math.max(startIndex, 0), tracks.length - 1);
  return { tracks, index, unplayable: [] };
}

export function markUnplayable(state: QueueState, id: string): QueueState {
  if (state.unplayable.includes(id)) return state;
  return { ...state, unplayable: [...state.unplayable, id] };
}

export function isPlayable(state: QueueState, index: number): boolean {
  const track = state.tracks[index];
  return !!track && !state.unplayable.includes(track.id);
}

export function playableCount(state: QueueState): number {
  return state.tracks.filter((t) => !state.unplayable.includes(t.id)).length;
}

export function currentTrack(state: QueueState): PlayerTrack | null {
  return state.tracks[state.index] ?? null;
}

/**
 * Walks at most tracks.length steps, so an all-unplayable queue returns -1
 * instead of spinning. That bound is the whole reason this is a pure function
 * with its own tests.
 */
function step(state: QueueState, direction: 1 | -1): number {
  const n = state.tracks.length;
  if (n === 0) return -1;
  const from = state.index < 0 ? (direction === 1 ? -1 : 0) : state.index;
  for (let k = 1; k <= n; k++) {
    const i = (((from + direction * k) % n) + n) % n;
    if (isPlayable(state, i)) return i;
  }
  return -1;
}

export function nextIndex(state: QueueState): number {
  return step(state, 1);
}

export function prevIndex(state: QueueState): number {
  return step(state, -1);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/player-queue.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the whole suite to check nothing regressed**

Run: `npm test`
Expected: PASS, including the six pre-existing test files.

- [ ] **Step 6: Commit**

```bash
git add src/lib/player/queue.ts tests/player-queue.test.ts
git commit -m "feat(player): pure queue logic with bounded skip-on-error"
```

---

### Task 3: YouTube engine adapter

**Files:**
- Create: `src/lib/player/youtubeEngine.ts`

**Interfaces:**
- Consumes: `PlayerEngine`, `PlayerTrack`, `EngineEvent` from `types.ts`; `youTubeVideoId` from `resolve.ts`.
- Produces: `createYouTubeEngine(): PlayerEngine`.

No unit test: this wraps a browser-only SDK. It is verified by the browser smoke test in Task 11. Keep it thin — that is the point.

- [ ] **Step 1: Write the adapter**

Create `src/lib/player/youtubeEngine.ts`:

```ts
import type {
  EngineEvent, EngineProgressPayload, EngineStatePayload, PlayerEngine, PlayerTrack,
} from './types';
import { youTubeVideoId } from './resolve';

const API_SRC = 'https://www.youtube.com/iframe_api';
let apiPromise: Promise<void> | null = null;

/** Loads the IFrame API once per page, chaining any pre-existing callback. */
function loadApi(): Promise<void> {
  if (apiPromise) return apiPromise;
  apiPromise = new Promise<void>((resolve, reject) => {
    const w = window as unknown as Record<string, any>;
    if (w.YT?.Player) {
      resolve();
      return;
    }
    const previous = w.onYouTubeIframeAPIReady;
    w.onYouTubeIframeAPIReady = () => {
      if (typeof previous === 'function') previous();
      resolve();
    };
    const script = document.createElement('script');
    script.src = API_SRC;
    script.async = true;
    script.onerror = () => reject(new Error('YouTube IFrame API failed to load'));
    document.head.appendChild(script);
  });
  return apiPromise;
}

export function createYouTubeEngine(): PlayerEngine {
  const listeners = new Map<EngineEvent, Set<(p?: unknown) => void>>();
  let player: any = null;
  let poll: ReturnType<typeof setInterval> | null = null;
  let destroyed = false;
  let pendingVolume = 70;

  const emit = (evt: EngineEvent, payload?: unknown) => {
    listeners.get(evt)?.forEach((cb) => cb(payload));
  };

  const stopPoll = () => {
    if (poll) {
      clearInterval(poll);
      poll = null;
    }
  };

  const startPoll = () => {
    if (poll) return;
    poll = setInterval(() => {
      if (!player?.getCurrentTime) return;
      emit('progress', {
        position: player.getCurrentTime() || 0,
        duration: player.getDuration() || 0,
      } as EngineProgressPayload);
    }, 250);
  };

  return {
    id: 'youtube',
    supportsVolume: true,

    async mount(container: HTMLElement) {
      await loadApi();
      if (destroyed) return;
      const w = window as unknown as Record<string, any>;
      await new Promise<void>((resolve) => {
        player = new w.YT.Player(container, {
          host: 'https://www.youtube-nocookie.com',
          playerVars: {
            controls: 0, modestbranding: 1, rel: 0,
            disablekb: 1, playsinline: 1, iv_load_policy: 3,
          },
          events: {
            onReady: () => {
              player.setVolume(pendingVolume);
              emit('ready');
              resolve();
            },
            onStateChange: (e: any) => {
              const YT = w.YT.PlayerState;
              if (e.data === YT.PLAYING) {
                emit('state', { playing: true } as EngineStatePayload);
                startPoll();
              } else if (e.data === YT.PAUSED) {
                emit('state', { playing: false } as EngineStatePayload);
                stopPoll();
              } else if (e.data === YT.ENDED) {
                emit('state', { playing: false } as EngineStatePayload);
                stopPoll();
                emit('ended');
              }
            },
            // The commonest real failure: embedding is refused at play time.
            onError: (e: any) => emit('error', e?.data ?? 'unknown'),
          },
        });
      });
    },

    async load(track: PlayerTrack, autoplay: boolean) {
      const id = youTubeVideoId(track.url);
      if (!id) {
        emit('error', 'unresolvable');
        return;
      }
      if (!player) return;
      if (autoplay) player.loadVideoById(id);
      else player.cueVideoById(id);
    },

    play() { player?.playVideo?.(); },
    pause() { player?.pauseVideo?.(); },
    seek(seconds: number) { player?.seekTo?.(seconds, true); },

    setVolume(pct: number) {
      pendingVolume = pct;
      player?.setVolume?.(pct);
    },

    destroy() {
      destroyed = true;
      stopPoll();
      listeners.clear();
      try { player?.destroy?.(); } catch { /* already gone */ }
      player = null;
    },

    on(evt: EngineEvent, cb: (p?: unknown) => void) {
      if (!listeners.has(evt)) listeners.set(evt, new Set());
      listeners.get(evt)!.add(cb);
      return () => listeners.get(evt)?.delete(cb);
    },
  };
}
```

- [ ] **Step 2: Typecheck**

Run: `npx tsc -p tsconfig.app.json --noEmit 2>&1 | grep "lib/player" || echo "clean"`
Expected: `clean`.

- [ ] **Step 3: Commit**

```bash
git add src/lib/player/youtubeEngine.ts
git commit -m "feat(player): YouTube IFrame API adapter"
```

---

### Task 4: Spotify engine adapter

**Files:**
- Create: `src/lib/player/spotifyEngine.ts`

**Interfaces:**
- Consumes: `PlayerEngine`, `PlayerTrack` from `types.ts`; `spotifyUri` from `resolve.ts`.
- Produces: `createSpotifyEngine(): PlayerEngine` with `supportsVolume: false`.

Two things here are **unverified against a live SDK** and the code must tolerate both outcomes (spec open items 2 and 3):
1. Whether the controller exposes a volume method. We declare `supportsVolume: false`, so the dock disables the slider. If a volume method is found during Task 11, flip the flag and implement `setVolume`.
2. The units in the `playback_update` payload. Spotify reports milliseconds in `position` / `duration`. The adapter normalises to seconds and **guards against both**, by treating implausibly large values as milliseconds.

- [ ] **Step 1: Write the adapter**

Create `src/lib/player/spotifyEngine.ts`:

```ts
import type {
  EngineEvent, EngineProgressPayload, EngineStatePayload, PlayerEngine, PlayerTrack,
} from './types';
import { spotifyUri } from './resolve';

const API_SRC = 'https://open.spotify.com/embed/iframe-api/v1';
let apiPromise: Promise<any> | null = null;

function loadApi(): Promise<any> {
  if (apiPromise) return apiPromise;
  apiPromise = new Promise<any>((resolve, reject) => {
    const w = window as unknown as Record<string, any>;
    w.onSpotifyIframeApiReady = (IFrameAPI: any) => resolve(IFrameAPI);
    const script = document.createElement('script');
    script.src = API_SRC;
    script.async = true;
    script.onerror = () => reject(new Error('Spotify Embed API failed to load'));
    document.head.appendChild(script);
  });
  return apiPromise;
}

/**
 * Spotify reports position/duration in milliseconds. Anything above this
 * threshold is therefore ms, not seconds — a track longer than ~2.8 hours
 * would be misread, which no row in music_links is.
 */
const MS_THRESHOLD = 10_000;
const toSeconds = (n: number): number =>
  !Number.isFinite(n) || n <= 0 ? 0 : n > MS_THRESHOLD ? n / 1000 : n;

export function createSpotifyEngine(): PlayerEngine {
  const listeners = new Map<EngineEvent, Set<(p?: unknown) => void>>();
  let controller: any = null;
  let destroyed = false;
  let sawFirstUpdate = false;

  const emit = (evt: EngineEvent, payload?: unknown) => {
    listeners.get(evt)?.forEach((cb) => cb(payload));
  };

  return {
    id: 'spotify',
    // Spotify's documented controller methods include no volume control.
    supportsVolume: false,

    async mount(container: HTMLElement) {
      const IFrameAPI = await loadApi();
      if (destroyed) return;
      await new Promise<void>((resolve) => {
        IFrameAPI.createController(
          container,
          { width: '100%', height: '80' },
          (ctrl: any) => {
            controller = ctrl;
            ctrl.addListener?.('ready', () => emit('ready'));
            ctrl.addListener?.('playback_update', (e: any) => {
              const d = e?.data ?? {};
              const position = toSeconds(Number(d.position));
              const duration = toSeconds(Number(d.duration));
              emit('progress', { position, duration } as EngineProgressPayload);
              if (typeof d.isPaused === 'boolean') {
                emit('state', { playing: !d.isPaused } as EngineStatePayload);
              }
              // Spotify has no distinct 'ended' event; detect the boundary.
              if (duration > 0 && position >= duration - 0.4 && sawFirstUpdate) {
                emit('ended');
              }
              sawFirstUpdate = true;
            });
            resolve();
          },
        );
      });
    },

    async load(track: PlayerTrack, autoplay: boolean) {
      const uri = spotifyUri(track.url);
      if (!uri) {
        emit('error', 'unresolvable');
        return;
      }
      if (!controller) return;
      sawFirstUpdate = false;
      controller.loadUri(uri);
      if (autoplay) {
        // loadUri does not autoplay; resume() after the embed swaps entity.
        setTimeout(() => controller?.resume?.(), 400);
      }
    },

    play() { controller?.resume?.(); },
    pause() { controller?.pause?.(); },
    seek(seconds: number) { controller?.seek?.(seconds); },

    // Declared unsupported; kept as a no-op so the interface stays uniform.
    setVolume() { /* see supportsVolume */ },

    destroy() {
      destroyed = true;
      listeners.clear();
      try { controller?.destroy?.(); } catch { /* already gone */ }
      controller = null;
    },

    on(evt: EngineEvent, cb: (p?: unknown) => void) {
      if (!listeners.has(evt)) listeners.set(evt, new Set());
      listeners.get(evt)!.add(cb);
      return () => listeners.get(evt)?.delete(cb);
    },
  };
}
```

- [ ] **Step 2: Typecheck**

Run: `npx tsc -p tsconfig.app.json --noEmit 2>&1 | grep "lib/player" || echo "clean"`
Expected: `clean`.

- [ ] **Step 3: Commit**

```bash
git add src/lib/player/spotifyEngine.ts
git commit -m "feat(player): Spotify Embed iFrame API adapter"
```

---

### Task 5: PlayerContext

**Files:**
- Create: `src/context/PlayerContext.tsx`

**Interfaces:**
- Consumes: everything from Tasks 1-4.
- Produces: `PlayerProvider` and `usePlayer()` returning:
  ```ts
  {
    tracks: PlayerTrack[]; index: number; current: PlayerTrack | null;
    status: 'idle' | 'loading' | 'playing' | 'paused';
    engineId: EngineId | null; position: number; duration: number;
    volume: number; supportsVolume: boolean;
    drawerOpen: boolean; videoLocked: boolean;
    loadQueue(tracks: PlayerTrack[], startIndex?: number, autoplay?: boolean): void;
    playTrack(index: number): void;
    toggle(): void; next(): void; prev(): void; stop(): void;
    seek(seconds: number): void; setVolume(pct: number): void;
    setDrawerOpen(open: boolean): void;
    registerContainer(id: EngineId, el: HTMLElement | null): void;
  }
  ```

`videoLocked` is true while a YouTube track is playing — the dock uses it to disable COLLAPSE, because audio-only YouTube playback breaks YouTube's terms.

- [ ] **Step 1: Write the provider**

Create `src/context/PlayerContext.tsx`:

```tsx
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react';
import type { EngineId, PlayerEngine, PlayerTrack } from '@/lib/player/types';
import { resolveEngine } from '@/lib/player/resolve';
import {
  currentTrack, loadQueue as buildQueue, markUnplayable,
  nextIndex, playableCount, prevIndex, type QueueState,
} from '@/lib/player/queue';
import { createYouTubeEngine } from '@/lib/player/youtubeEngine';
import { createSpotifyEngine } from '@/lib/player/spotifyEngine';

type Status = 'idle' | 'loading' | 'playing' | 'paused';

interface PlayerValue {
  tracks: PlayerTrack[];
  index: number;
  current: PlayerTrack | null;
  status: Status;
  engineId: EngineId | null;
  position: number;
  duration: number;
  volume: number;
  supportsVolume: boolean;
  drawerOpen: boolean;
  videoLocked: boolean;
  playableCount: number;
  loadQueue: (tracks: PlayerTrack[], startIndex?: number, autoplay?: boolean) => void;
  playTrack: (index: number) => void;
  toggle: () => void;
  next: () => void;
  prev: () => void;
  stop: () => void;
  seek: (seconds: number) => void;
  setVolume: (pct: number) => void;
  setDrawerOpen: (open: boolean) => void;
  registerContainer: (id: EngineId, el: HTMLElement | null) => void;
}

const PlayerContext = createContext<PlayerValue | null>(null);

export function usePlayer(): PlayerValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used inside PlayerProvider');
  return ctx;
}

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const [queue, setQueue] = useState<QueueState>({ tracks: [], index: -1, unplayable: [] });
  const [status, setStatus] = useState<Status>('idle');
  const [engineId, setEngineId] = useState<EngineId | null>(null);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(70);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const containers = useRef<Partial<Record<EngineId, HTMLElement>>>({});
  const engines = useRef<Partial<Record<EngineId, PlayerEngine>>>({});
  const mounting = useRef<Partial<Record<EngineId, Promise<void>>>>({});
  const queueRef = useRef(queue);
  queueRef.current = queue;

  const registerContainer = useCallback((id: EngineId, el: HTMLElement | null) => {
    if (el) containers.current[id] = el;
    else delete containers.current[id];
  }, []);

  /** Creates and mounts an engine on first use, once. */
  const getEngine = useCallback(async (id: EngineId): Promise<PlayerEngine | null> => {
    if (engines.current[id]) {
      await mounting.current[id];
      return engines.current[id]!;
    }
    const container = containers.current[id];
    if (!container) return null;

    const engine = id === 'youtube' ? createYouTubeEngine() : createSpotifyEngine();
    engines.current[id] = engine;

    engine.on('state', (p) => {
      const playing = (p as { playing: boolean })?.playing;
      setStatus(playing ? 'playing' : 'paused');
    });
    engine.on('progress', (p) => {
      const prog = p as { position: number; duration: number };
      setPosition(prog.position);
      if (prog.duration > 0) setDuration(prog.duration);
    });
    engine.on('ended', () => advance(1));
    engine.on('error', () => {
      const track = currentTrack(queueRef.current);
      if (!track) return;
      console.warn(`[player] engine refused "${track.title}" — skipping`);
      const marked = markUnplayable(queueRef.current, track.id);
      setQueue(marked);
      queueRef.current = marked;
      advance(1);
    });

    const p = engine.mount(container).catch((err) => {
      console.warn('[player] engine failed to mount', err);
      delete engines.current[id];
    });
    mounting.current[id] = p;
    await p;
    engine.setVolume(volume);
    return engines.current[id] ?? null;
  }, [volume]);

  /** Loads an index, pausing whichever engine is not needed. */
  const activate = useCallback(async (index: number, autoplay: boolean) => {
    const state = queueRef.current;
    const track = state.tracks[index];
    if (!track) {
      setStatus('idle');
      return;
    }
    const id = resolveEngine(track.url);
    if (!id) {
      console.warn(`[player] unplayable url on "${track.title}" — skipping`);
      const marked = markUnplayable(state, track.id);
      setQueue(marked);
      queueRef.current = marked;
      const nxt = nextIndex(marked);
      if (nxt !== -1 && nxt !== index) void activate(nxt, autoplay);
      else setStatus('idle');
      return;
    }

    // Only one engine sounds at a time.
    (Object.keys(engines.current) as EngineId[]).forEach((other) => {
      if (other !== id) engines.current[other]?.pause();
    });

    setStatus('loading');
    setPosition(0);
    setDuration(0);
    setEngineId(id);
    // The YouTube frame has to be on screen while it plays.
    if (id === 'youtube' && autoplay) setDrawerOpen(true);

    const engine = await getEngine(id);
    if (!engine) {
      setStatus('idle');
      return;
    }
    await engine.load(track, autoplay);
    if (!autoplay) setStatus('paused');
  }, [getEngine]);

  const advance = useCallback((dir: 1 | -1) => {
    const state = queueRef.current;
    const i = dir === 1 ? nextIndex(state) : prevIndex(state);
    if (i === -1) {
      setStatus('idle');
      return;
    }
    const updated = { ...state, index: i };
    setQueue(updated);
    queueRef.current = updated;
    void activate(i, true);
  }, [activate]);

  const loadQueue = useCallback(
    (tracks: PlayerTrack[], startIndex = 0, autoplay = true) => {
      const next = buildQueue(tracks, startIndex);
      setQueue(next);
      queueRef.current = next;
      if (next.index === -1) {
        setStatus('idle');
        return;
      }
      void activate(next.index, autoplay);
    },
    [activate],
  );

  const playTrack = useCallback((index: number) => {
    const state = queueRef.current;
    if (index < 0 || index >= state.tracks.length) return;
    const updated = { ...state, index };
    setQueue(updated);
    queueRef.current = updated;
    void activate(index, true);
  }, [activate]);

  const toggle = useCallback(() => {
    const engine = engineId ? engines.current[engineId] : null;
    if (!engine) {
      if (queueRef.current.index >= 0) void activate(queueRef.current.index, true);
      return;
    }
    if (status === 'playing') engine.pause();
    else engine.play();
  }, [engineId, status, activate]);

  const stop = useCallback(() => {
    (Object.values(engines.current) as PlayerEngine[]).forEach((e) => e?.pause());
    setStatus('paused');
    setPosition(0);
  }, []);

  const seek = useCallback((seconds: number) => {
    if (!engineId) return;
    engines.current[engineId]?.seek(seconds);
    setPosition(seconds);
  }, [engineId]);

  const setVolume = useCallback((pct: number) => {
    setVolumeState(pct);
    (Object.values(engines.current) as PlayerEngine[]).forEach((e) => e?.setVolume(pct));
  }, []);

  // Tear every engine down when the app unmounts.
  useEffect(() => () => {
    (Object.values(engines.current) as PlayerEngine[]).forEach((e) => e?.destroy());
    engines.current = {};
  }, []);

  const value = useMemo<PlayerValue>(() => ({
    tracks: queue.tracks,
    index: queue.index,
    current: currentTrack(queue),
    status,
    engineId,
    position,
    duration,
    volume,
    supportsVolume: engineId ? (engines.current[engineId]?.supportsVolume ?? true) : true,
    drawerOpen,
    videoLocked: engineId === 'youtube' && status === 'playing',
    playableCount: playableCount(queue),
    loadQueue,
    playTrack,
    toggle,
    next: () => advance(1),
    prev: () => advance(-1),
    stop,
    seek,
    setVolume,
    setDrawerOpen,
    registerContainer,
  }), [
    queue, status, engineId, position, duration, volume, drawerOpen,
    loadQueue, playTrack, toggle, advance, stop, seek, setVolume, registerContainer,
  ]);

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}
```

- [ ] **Step 2: Typecheck**

Run: `npx tsc -p tsconfig.app.json --noEmit 2>&1 | grep -E "PlayerContext|lib/player" || echo "clean"`
Expected: `clean`.

If TypeScript complains that `advance` is used before declaration inside `getEngine`, hoist `advance` above `getEngine` — both are `useCallback`s and the reference is only dereferenced at event time.

- [ ] **Step 3: Commit**

```bash
git add src/context/PlayerContext.tsx
git commit -m "feat(player): PlayerProvider owning queue, engines and transport state"
```

---

### Task 6: The dock UI

**Files:**
- Create: `src/components/player/MusicDock.tsx`

**Interfaces:**
- Consumes: `usePlayer` from `src/context/PlayerContext.tsx`.
- Produces: default-exported `MusicDock`.

- [ ] **Step 1: Write the component**

Create `src/components/player/MusicDock.tsx`:

```tsx
import { useCallback } from 'react';
import { Music, Play, Pause, SkipBack, SkipForward, Square } from 'lucide-react';
import { usePlayer } from '@/context/PlayerContext';

const BAR_WIDTH = 30;

function fmt(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function MusicDock() {
  const p = usePlayer();

  const ytRef = useCallback(
    (el: HTMLDivElement | null) => p.registerContainer('youtube', el),
    [p.registerContainer],
  );
  const spRef = useCallback(
    (el: HTMLDivElement | null) => p.registerContainer('spotify', el),
    [p.registerContainer],
  );

  const playing = p.status === 'playing';
  const filled = p.duration > 0 ? Math.round((p.position / p.duration) * BAR_WIDTH) : 0;

  const onScrub = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!p.duration) return;
    const r = e.currentTarget.getBoundingClientRect();
    p.seek(p.duration * ((e.clientX - r.left) / r.width));
  };

  // An empty catalogue gets no dock at all, rather than dead controls.
  if (p.tracks.length === 0) return null;

  return (
    <div
      className="fixed bottom-0 left-0 right-0 z-40 bg-background border-t"
      style={{ borderColor: 'hsl(var(--ascii-border))' }}
    >
      <div className="max-w-5xl mx-auto px-4">

        {/* ---- drawer ---- */}
        <div
          className="overflow-hidden transition-all duration-200"
          style={{ maxHeight: p.drawerOpen ? 340 : 0 }}
        >
          <div className="py-3 grid gap-4 md:grid-cols-[260px_1fr]">
            <div>
              {/* Both engine containers stay mounted; only the active one shows. */}
              <div className={p.engineId === 'youtube' ? 'block' : 'hidden'}>
                <div className="w-full aspect-video bg-black ascii-box overflow-hidden">
                  <div ref={ytRef} className="w-full h-full" />
                </div>
              </div>
              <div className={p.engineId === 'spotify' ? 'block' : 'hidden'}>
                <div ref={spRef} className="w-full" />
              </div>
              {p.engineId === 'youtube' && (
                <pre className="ascii-dim text-[9px] mt-1 whitespace-pre-wrap">
                  video stays visible while playing
                </pre>
              )}
            </div>

            <div>
              <pre className="ascii-dim text-[9px] mb-2">— QUEUE —</pre>
              <div className="max-h-44 overflow-y-auto">
                {p.tracks.map((t, i) => (
                  <button
                    key={t.id}
                    onClick={() => p.playTrack(i)}
                    className={`w-full flex items-center gap-2 px-1 py-1 text-left text-xs ascii-nav-link hover:ascii-highlight ${
                      i === p.index ? 'ascii-highlight' : ''
                    }`}
                  >
                    <span className="ascii-dim tabular-nums">
                      {String(i + 1).padStart(2, '0')}
                    </span>
                    <span className="flex-1 min-w-0 truncate">
                      {t.title}
                      {t.artist ? ` — ${t.artist}` : ''}
                    </span>
                    <span className="ascii-dim text-[9px]">
                      {t.platform === 'Spotify' ? 'SP' : 'YT'}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* ---- bar ---- */}
        <div className="py-2 flex flex-col md:grid md:grid-cols-[1fr_2fr_1fr] md:items-center gap-2 md:gap-4">

          <div className="flex items-center gap-2 min-w-0">
            <div className="w-9 h-9 flex-shrink-0 ascii-box flex items-center justify-center">
              <Music className={`w-4 h-4 ascii-highlight ${playing ? 'animate-pulse' : ''}`} />
            </div>
            <div className="min-w-0">
              <pre className="ascii-highlight text-xs font-bold truncate">
                {p.current?.title ?? '—'}
              </pre>
              <pre className="ascii-dim text-[10px] truncate">
                {p.current?.platform ?? ''}
                {p.current?.artist ? ` · ${p.current.artist}` : ''}
              </pre>
            </div>
          </div>

          <div className="flex flex-col gap-1 min-w-0">
            <div className="flex items-center justify-center gap-1">
              <button onClick={p.prev} aria-label="Previous"
                className="ascii-nav-link hover:ascii-highlight p-1.5 ascii-box">
                <SkipBack className="w-3.5 h-3.5" />
              </button>
              <button onClick={p.toggle} aria-label={playing ? 'Pause' : 'Play'}
                className="ascii-nav-link hover:ascii-highlight p-1.5 ascii-box px-3">
                {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              </button>
              <button onClick={p.next} aria-label="Next"
                className="ascii-nav-link hover:ascii-highlight p-1.5 ascii-box">
                <SkipForward className="w-3.5 h-3.5" />
              </button>
              <button onClick={p.stop} aria-label="Stop"
                className="ascii-nav-link hover:ascii-highlight p-1.5 ascii-box">
                <Square className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex items-center gap-2">
              <pre className="ascii-dim text-[10px] tabular-nums">{fmt(p.position)}</pre>
              <div onClick={onScrub} className="flex-1 min-w-0 cursor-pointer overflow-hidden">
                <pre className="text-[11px] leading-none whitespace-nowrap">
                  <span className="ascii-highlight">{'▓'.repeat(Math.max(0, filled))}</span>
                  <span className="ascii-dim">{'░'.repeat(Math.max(0, BAR_WIDTH - filled))}</span>
                </pre>
              </div>
              <pre className="ascii-dim text-[10px] tabular-nums">{fmt(p.duration)}</pre>
            </div>
          </div>

          <div className="flex items-center justify-start md:justify-end gap-2">
            <label className="flex items-center gap-1">
              <pre className="ascii-dim text-[9px]">VOL</pre>
              <input
                type="range" min={0} max={100} value={p.volume}
                disabled={!p.supportsVolume}
                title={p.supportsVolume ? 'Volume' : 'This platform does not expose volume control'}
                onChange={(e) => p.setVolume(Number(e.target.value))}
                className="w-14 disabled:opacity-30"
                aria-label="Volume"
              />
            </label>
            <button
              onClick={() => p.setDrawerOpen(!p.drawerOpen)}
              disabled={p.drawerOpen && p.videoLocked}
              title={
                p.drawerOpen && p.videoLocked
                  ? 'The YouTube frame must stay visible while it plays'
                  : 'Queue'
              }
              className="ascii-nav-link hover:ascii-highlight text-[10px] px-2 py-1 ascii-box disabled:opacity-30"
            >
              {p.drawerOpen ? 'COLLAPSE' : 'EXPAND'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Typecheck**

Run: `npx tsc -p tsconfig.app.json --noEmit 2>&1 | grep "MusicDock" || echo "clean"`
Expected: `clean`.

- [ ] **Step 3: Commit**

```bash
git add src/components/player/MusicDock.tsx
git commit -m "feat(player): bottom-docked player UI in the ASCII system"
```

---

### Task 7: Mount the dock and widen the CSP

Nothing renders until this task. It is also the only task that touches security configuration.

**Files:**
- Modify: `src/App.tsx` (imports near line 39-51; render tree lines 117-164)
- Modify: `vercel.json` (the `Content-Security-Policy` value)

**Interfaces:**
- Consumes: `PlayerProvider` (Task 5), `MusicDock` (Task 6).
- Produces: a mounted dock available to every route, and `usePlayer()` usable from `TerminalCommand` and `HearThisButton`.

- [ ] **Step 1: Add the imports to `src/App.tsx`**

After the existing `import VpnGuard from "@/components/VpnGuard";` line (line 51), add:

```tsx
import { PlayerProvider } from "@/context/PlayerContext";
import MusicDock from "@/components/player/MusicDock";
```

- [ ] **Step 2: Wrap the tree and mount the dock**

In `AppContent`'s return, wrap everything inside `<VpnGuard>` with `<PlayerProvider>` and add `<MusicDock />` beside `QuickCreateButton`. The provider must sit above both `TerminalCommand` and `Routes`, because the terminal's mood commands call `usePlayer()`.

Replace lines 117-164 with:

```tsx
    <VpnGuard>
      <PlayerProvider>
        <ScanlineEffect />
        {showTerminal && <TerminalCommand onClose={() => setShowTerminal(false)} />}
        <VerifyEmailBanner />
        <PageTransition>
          <Suspense fallback={<div className="min-h-screen flex items-center justify-center bg-background"><div className="text-primary animate-pulse">Loading...</div></div>}>
            <RestrictionGuard>
              <Routes>
                <Route path="/" element={<Index />} />
                <Route path="/manage" element={<ManagePosts />} />
                <Route path="/posts" element={<Posts />} />
                <Route path="/post/:slug" element={<PostDetail />} />
                <Route path="/thread/:threadId" element={<ThreadView />} />
                <Route path="/search" element={<SearchResults />} />
                <Route path="/user/:username" element={<UserProfile />} />
                <Route path="/u/:username" element={<UserProfile />} />
                <Route path="/bookmarks" element={<Bookmarks />} />
                <Route path="/drafts" element={<Drafts />} />
                <Route path="/create" element={<CreatePost />} />
                <Route path="/admin/mfa" element={<AdminMFAEnrollment />} />
                <Route path="/crowd" element={<AdminDashboard />} />
                <Route path="/about" element={<About />} />
                <Route path="/contact" element={<Contact />} />
                <Route path="/ascii" element={<AsciiTools />} />
                <Route path="/ascii/gallery" element={<AsciiGallery />} />
                <Route path="/login" element={<Login />} />
                <Route path="/register" element={<Register />} />
                <Route path="/forgot-password" element={<ForgotPassword />} />
                <Route path="/reset-password" element={<ResetPassword />} />
                <Route path="/profile" element={<Profile />} />
                <Route path="/profile/edit" element={<ProfileEdit />} />
                <Route path="/chat" element={<ChatPage />} />
                <Route path="/leaderboard" element={<Leaderboard />} />
                {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
                <Route path="/verify" element={<VerifyEmail />} />
                <Route path="*" element={<NotFound />} />
              </Routes>
            </RestrictionGuard>
          </Suspense>
        </PageTransition>

        {/* Quick Create FAB - hidden on mobile to avoid conflict with terminal */}
        <div className="hidden md:block">
          <QuickCreateButton />
        </div>

        {/* Mounted once, outside the router, so playback survives navigation. */}
        <MusicDock />
      </PlayerProvider>
    </VpnGuard>
```

- [ ] **Step 3: Keep page content clear of the dock**

In `src/index.css`, inside the existing `@layer base` block's `body` rule, add a bottom padding so the feed can always scroll clear of the fixed dock:

```css
    /* Room for the fixed music dock (src/components/player/MusicDock.tsx). */
    padding-bottom: 7rem;
```

- [ ] **Step 4: Widen `script-src` in `vercel.json`**

In the `Content-Security-Policy` header value, change only the `script-src` directive:

from
```
script-src 'self' https://va.vercel-scripts.com;
```
to
```
script-src 'self' https://va.vercel-scripts.com https://www.youtube.com https://open.spotify.com;
```

Leave `script-src-attr 'none'`, `frame-ancestors 'none'`, `frame-src` and `connect-src` exactly as they are — `frame-src` already permits `open.spotify.com`, `www.youtube.com` and `www.youtube-nocookie.com`, and `connect-src` already permits `open.spotify.com`.

- [ ] **Step 5: Verify the security gate still passes**

Run: `npm run check:security`
Expected: PASS. The H8 check at `scripts/security-invariants.mjs:153-170` only fails on `'unsafe-inline'` in `script-src` or a missing `frame-ancestors 'none'`, neither of which changed.

- [ ] **Step 6: Build**

Run: `npm run build`
Expected: succeeds.

- [ ] **Step 7: Commit**

```bash
git add src/App.tsx src/index.css vercel.json
git commit -m "feat(player): mount the dock above the router; admit both SDK hosts to the CSP"
```

---

### Task 8: Rewire HEAR THIS

Deletes the first redirect. The sidebar box becomes a thin control over the dock instead of a fake transport.

**Files:**
- Modify: `src/components/HearThisButton.tsx` (replace wholesale)

**Interfaces:**
- Consumes: `usePlayer` (Task 5), `useMusicLinks` (`src/hooks/useMusicLinks.ts`), `LiveListenersModal`.
- Produces: no new exports.

- [ ] **Step 1: Replace the component**

Replace the whole contents of `src/components/HearThisButton.tsx`:

```tsx
import { useState } from "react";
import { Music, Play, Users } from "lucide-react";
import { useMusicLinks } from "@/hooks/useMusicLinks";
import LiveListenersModal from "./effects/LiveListenersModal";
import { usePlayer } from "@/context/PlayerContext";
import type { PlayerTrack } from "@/lib/player/types";

/**
 * Hands the catalogue to the dock. This used to call window.open() for every
 * transport button, which threw the reader out of the site; playback now lives
 * in MusicDock and this is just the entry point.
 */
const HearThisButton = () => {
    const [isLiveModalOpen, setIsLiveModalOpen] = useState(false);
    const { musicLinks: allMusicLinks, loading } = useMusicLinks();
    const player = usePlayer();

    const musicLinks = allMusicLinks.filter((link) => !link.is_hidden);

    const tracks: PlayerTrack[] = musicLinks.map((link) => ({
        id: link.id,
        title: link.title,
        platform: link.platform,
        url: link.url,
    }));

    const start = () => {
        if (tracks.length === 0) return;
        player.loadQueue(tracks, 0, true);
        player.setDrawerOpen(true);
    };

    if (loading) {
        return (
            <div className="w-full ascii-box p-4 opacity-50">
                <div className="flex items-center justify-center">
                    <Music className="w-5 h-5 ascii-highlight animate-pulse" />
                    <pre className="ascii-dim text-xs ml-2">Loading...</pre>
                </div>
            </div>
        );
    }

    return (
        <div className="w-full ascii-box p-4 space-y-3 relative">
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                    <Music className="w-5 h-5 ascii-highlight" />
                    <div className="text-left">
                        <pre className="ascii-highlight text-sm font-bold">HEAR THIS</pre>
                        <div className="flex items-center gap-2 mt-0.5">
                            <pre className="ascii-dim text-xs">
                                {tracks.length > 0 ? `${tracks.length} songs` : "No songs yet"}
                            </pre>
                            <button
                                onClick={() => setIsLiveModalOpen(true)}
                                className="flex items-center gap-1 text-[10px] text-green-500/80 hover:text-green-400 border border-green-900/50 hover:border-green-500/50 rounded px-1.5 py-0.5 transition-colors bg-green-950/20"
                                title="See who is listening to Spotify live"
                            >
                                <Users className="w-3 h-3" />
                                Live
                            </button>
                        </div>
                    </div>
                </div>
                <div className="ascii-dim text-xs hidden sm:block">🎵</div>
            </div>

            {tracks.length > 0 ? (
                <div className="border-t border-ascii-border pt-3">
                    <button
                        onClick={start}
                        className="w-full flex items-center justify-center gap-2 ascii-nav-link hover:ascii-highlight p-2 border border-ascii-border transition-colors bg-ascii-highlight/10"
                    >
                        <Play className="w-4 h-4" />
                        <pre className="text-xs">PLAY IN DOCK</pre>
                    </button>
                    <pre className="ascii-dim text-[10px] mt-2 text-center">
                        plays at the bottom of the page — you stay here
                    </pre>
                </div>
            ) : (
                <div className="border-t border-ascii-border pt-3">
                    <pre className="ascii-dim text-[10px]">
                        Admin can add songs in the Admin Dashboard.
                    </pre>
                </div>
            )}

            <LiveListenersModal isOpen={isLiveModalOpen} onClose={() => setIsLiveModalOpen(false)} />
        </div>
    );
};

export default HearThisButton;
```

- [ ] **Step 2: Confirm the redirect is gone**

Run: `grep -n "window.open\|location.href" src/components/HearThisButton.tsx || echo "no redirects"`
Expected: `no redirects`.

- [ ] **Step 3: Typecheck**

Run: `npx tsc -p tsconfig.app.json --noEmit 2>&1 | grep "HearThisButton" || echo "clean"`
Expected: `clean`.

- [ ] **Step 4: Commit**

```bash
git add src/components/HearThisButton.tsx
git commit -m "feat(player): HEAR THIS feeds the dock instead of opening a new tab"
```

---

### Task 9: Rewire the terminal mood commands

Deletes the second redirect — the worse one, since `location.href` discarded the whole session view.

**Files:**
- Modify: `src/components/TerminalCommand.tsx` (`playMoodMusic`, lines 166-199)

**Interfaces:**
- Consumes: `usePlayer` (Task 5).
- Produces: no new exports.

- [ ] **Step 1: Add the hook to the component**

Near the other hooks at the top of the `TerminalCommand` component body, add:

```tsx
    const player = usePlayer();
```

and add the import beside the existing ones:

```tsx
import { usePlayer } from "@/context/PlayerContext";
```

- [ ] **Step 2: Replace `playMoodMusic`**

Replace the whole `playMoodMusic` function (lines 166-199) with:

```tsx
    const playMoodMusic = async (mood: string): Promise<string> => {
        try {
            const { data, error } = await supabase
                .from('music_links')
                .select('id, url, title, platform')
                .eq('mood', mood)
                .eq('is_active', true);

            if (error) {
                console.error('Mood fetch error:', error);
                return `Error: Could not fetch ${mood} music. (Database might be missing 'mood' column)`;
            }

            if (!data || data.length === 0) {
                return `No ${mood} music found. Add some songs with '${mood}' mood in Admin Console!`;
            }

            // resolveEngine() inside the player rejects anything outside the
            // host allowlist, so the guard that used to sit on this sink now
            // lives at the single entry point into playback.
            const tracks = data.map((row: any) => ({
                id: row.id,
                title: row.title,
                platform: row.platform,
                url: row.url,
            }));

            const start = Math.floor(Math.random() * tracks.length);
            player.loadQueue(tracks, start, true);
            player.setDrawerOpen(true);

            return `Playing ${mood} vibes in the dock: ${tracks[start].title} (${tracks[start].platform})`;
        } catch (e: any) {
            return `Error: ${e.message}`;
        }
    };
```

- [ ] **Step 3: Confirm the navigation is gone from the music path**

Run: `sed -n '160,205p' src/components/TerminalCommand.tsx | grep -n "location.href" || echo "no redirect in playMoodMusic"`
Expected: `no redirect in playMoodMusic`.

Other `location.href` calls elsewhere in this file are route navigation (`goto`, `post`, `search`) and must stay.

- [ ] **Step 4: Remove the now-unused import if the linter flags it**

Run: `grep -n "isSafeMusicUrl" src/components/TerminalCommand.tsx`

If the only remaining reference is the `import` line (the admin `addsong` path at ~line 642 may still use `validateMusicUrl`, which is separate), delete the `isSafeMusicUrl` import. If any usage remains, leave it.

- [ ] **Step 5: Typecheck**

Run: `npx tsc -p tsconfig.app.json --noEmit 2>&1 | grep "TerminalCommand" || echo "clean"`
Expected: `clean`.

- [ ] **Step 6: Commit**

```bash
git add src/components/TerminalCommand.tsx
git commit -m "feat(player): mood commands load the dock instead of navigating away"
```

---

### Task 10: Let a post hand its track to the dock

A post embed and the dock can otherwise both play at once and fight for the speakers.

**Files:**
- Modify: `src/components/MusicEmbed.tsx`

**Interfaces:**
- Consumes: `usePlayer` (Task 5).
- Produces: no new exports. The existing inline iframe stays — removing it is out of scope.

- [ ] **Step 1: Add the import and hook**

Add to the imports in `src/components/MusicEmbed.tsx`:

```tsx
import { usePlayer } from '@/context/PlayerContext';
```

Inside the `MusicEmbed` component body, beside the existing `useState` calls, add:

```tsx
    const player = usePlayer();
```

- [ ] **Step 2: Add the handoff control**

Inside the `if (displayMetadata)` branch, directly after the `<MusicCard ... />` element, add:

```tsx
                {/* Hand playback to the dock so two players never sound at once. */}
                <button
                    onClick={() => {
                        setShowEmbed(false);
                        player.loadQueue(
                            [{
                                id: url,
                                title: displayMetadata.title,
                                artist: displayMetadata.artist,
                                platform: platform === 'spotify' ? 'Spotify' : 'YouTube Music',
                                url,
                            }],
                            0,
                            true,
                        );
                        player.setDrawerOpen(true);
                    }}
                    className="mt-2 flex items-center gap-1.5 text-xs ascii-dim hover:ascii-highlight transition-colors"
                >
                    ▶ Send to dock
                </button>
```

Note `id: url` — a post's embed has no `music_links` row, so the URL is the stable identity here.

- [ ] **Step 3: Typecheck**

Run: `npx tsc -p tsconfig.app.json --noEmit 2>&1 | grep "MusicEmbed" || echo "clean"`
Expected: `clean`.

- [ ] **Step 4: Commit**

```bash
git add src/components/MusicEmbed.tsx
git commit -m "feat(player): post embeds can hand their track to the dock"
```

---

### Task 11: Full verification and the three unknowns

The adapters are not unit tested by design, so this task is where they are actually proven. **Do not mark the feature done without completing the browser checks.**

**Files:**
- Modify: `src/lib/player/spotifyEngine.ts` (only if finding 2 or 3 below requires it)
- Modify: `CLAUDE.md` (record the durable facts)

- [ ] **Step 1: Run the full gate**

Run: `npm run verify`
Expected: PASS — security invariants, api typecheck, tests, build.

- [ ] **Step 2: Start the dev server**

Run: `npm run dev`
Then open the printed localhost URL.

- [ ] **Step 3: Work through the smoke test**

Check each, and note the result:

1. Sidebar → **PLAY IN DOCK**. The dock appears at the bottom; a track starts.
2. Play a **YouTube** row from the queue: the drawer opens, the video is visible, and COLLAPSE is disabled.
3. Play a **Spotify** row: the dock's own ▶/❚❚, scrub and next/prev drive it, and COLLAPSE works.
4. Switch mid-playback from a SP row to a YT row and back: only one is ever audible.
5. Navigate between routes (`/`, `/posts`, a post) while playing: **playback must not stop**.
6. Open the terminal (`~`) and run `happy`: a track loads in the dock and the page does **not** navigate.
7. Open DevTools console: **no CSP violations**, and no uncaught errors.

- [ ] **Step 4: Resolve open item 1 — Spotify preview length**

With no Spotify account logged into the browser, play a Spotify row and let it run. Record whether it stops at roughly 30 seconds or plays the full track.

If it is a preview, add a label to the dock so the UI does not over-promise. In `src/components/player/MusicDock.tsx`, in the now-playing block after the platform line, add:

```tsx
              {p.engineId === 'spotify' && (
                <pre className="ascii-dim text-[9px]">preview · log in to Spotify for full tracks</pre>
              )}
```

- [ ] **Step 5: Resolve open item 2 — Spotify volume**

In the console with a Spotify row loaded, inspect the controller for a volume method:

```js
// In DevTools, after a Spotify row has played at least once:
// The dock keeps no global handle, so check the prototype surface instead:
Object.getOwnPropertyNames(
  Object.getPrototypeOf(document.querySelector('iframe[src*="open.spotify.com"]') ? {} : {})
);
```

The reliable check is the documented method list: if `setVolume` does not exist, leave `supportsVolume: false` — the slider is already disabled with an explanatory tooltip. If it does exist, set `supportsVolume: true` in `src/lib/player/spotifyEngine.ts` and implement:

```ts
    setVolume(pct: number) { controller?.setVolume?.(pct / 100); },
```

- [ ] **Step 6: Resolve open item 3 — `playback_update` units**

With a Spotify row playing, log one event to confirm the units the adapter normalises:

```js
// Paste in DevTools before pressing play on a Spotify row:
window.__spyUpdate = true;
```

Simpler and sufficient: watch the dock's own time readout. If the elapsed time advances about 1000× too fast, the `MS_THRESHOLD` branch in `toSeconds` is inverted for this payload — adjust `toSeconds` so the reported values land in seconds, and re-check.

- [ ] **Step 7: Record the durable facts in `CLAUDE.md`**

Add to the **Architecture decisions that still stand** section:

```markdown
- **Music plays in a bottom dock, never by redirect.** `PlayerProvider`
  (`src/context/PlayerContext.tsx`) owns queue and transport state and is
  mounted above `<Routes>`; `MusicDock` is a sibling of `<PageTransition>` in
  `App.tsx`. Mounting it inside a page component would tear down playback on
  every route change. Two SDK adapters (`src/lib/player/youtubeEngine.ts`,
  `spotifyEngine.ts`) sit behind the `PlayerEngine` interface, so the dock never
  knows which platform is playing and a third source is a new adapter, not a
  rewrite. All testable logic is in `src/lib/player/resolve.ts` and
  `queue.ts`; the adapters are deliberately thin because an SDK wrapper cannot
  be unit tested.
```

Add to the **Security conventions** list:

```markdown
12. **`resolveEngine()` (`src/lib/player/resolve.ts`) is the only entry point
    from stored music URLs into playback,** and it calls `isSafeMusicUrl()`
    itself. `music_links.url` is attacker-influenced stored data; before
    2026-11-30g any logged-in account could write it. Never pass a stored URL
    to an engine, an iframe `src`, or a navigation without going through it.
    The CSP admits `https://www.youtube.com` and `https://open.spotify.com` in
    `script-src` solely for these two SDKs.
```

Add to the **Gotchas** list:

```markdown
- A YouTube embed must stay visible while it plays (audio-only breaks YouTube's
  terms), so the dock force-opens its drawer and disables COLLAPSE for YouTube
  rows. Spotify's 80px embed has no such constraint.
- A real audio spectrum is impossible for both engines — Web Audio cannot read a
  cross-origin iframe. Don't add a visualiser that fakes it.
```

- [ ] **Step 8: Final gate and commit**

Run: `npm run verify`
Expected: PASS.

```bash
git add -A
git commit -m "docs(player): record dock architecture and the SDK findings"
```

---

## Self-Review

**Spec coverage.** Every spec section maps to a task: the problem statement → Tasks 8/9; architecture and file table → Tasks 1-7; dock UI and the YouTube video constraint → Task 6 (`videoLocked`) and Task 7; changes-to-existing-files table → Tasks 7-10; security → Task 1 (`resolveEngine` chokepoint) and Task 7 (CSP); error handling → the `error`/`ended` handlers in Tasks 3-5 plus `markUnplayable` in Task 2 and the empty-catalogue early return in Task 6; testing → Tasks 1, 2 and 11; all three open items → Task 11 Steps 4-6. The spec's `supportsVolume` capability rule is implemented in Task 1 (interface), Task 4 (`false`) and Task 6 (disabled slider).

**Out-of-scope items confirmed absent:** no audio upload, no `tracks` table, no `media` bucket change, no spectrum analyser, no removal of post embeds, no change to `useSpotifyPresence` or the Live-listeners modal.

**Type consistency.** `PlayerTrack`, `PlayerEngine`, `EngineId`, `QueueState` are defined in Tasks 1-2 and used with identical names and shapes in Tasks 3-10. `loadQueue` appears twice deliberately and is disambiguated: the pure builder in `queue.ts` is imported into `PlayerContext.tsx` aliased as `buildQueue`, while the context exposes its own `loadQueue` action. `registerContainer(id, el)`, `videoLocked`, `supportsVolume` and `playableCount` are declared in Task 5's interface block and consumed under those exact names in Task 6.

**Known rough edge, flagged not hidden:** Task 11 Steps 5 and 6 are inspection steps whose console one-liners are awkward because the dock intentionally keeps no global handle on the controller. The decisive check in both cases is the dock's own observable behaviour (slider disabled; time readout advancing at the right rate), which is what the step instructs the implementer to rely on.
