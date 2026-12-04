import type { PlayerTrack } from './types';

/**
 * How many playable tracks the radio keeps queued ahead of the current one.
 * Big enough that the drawer shows a real "up next", small enough that the
 * queue list does not balloon on every advance.
 */
export const RADIO_LOOKAHEAD = 5;

/**
 * How much already-played history the radio keeps behind the current track.
 * Unbounded growth is a real cost, not a theoretical one: 30-second Spotify
 * previews advance about twice a minute, so an afternoon of radio would put
 * hundreds of rows in the drawer's list. PREV cannot reach past this.
 */
export const RADIO_HISTORY = 40;

export interface QueueState {
  tracks: PlayerTrack[];
  /** -1 when nothing is selected (empty queue, or all tracks unplayable). */
  index: number;
  /** Track ids an engine refused to play. */
  unplayable: string[];
  /** When true the queue never ends: reaching the end appends more. */
  radio: boolean;
  /**
   * The pool the radio reseeds from. Kept separate from `tracks` because
   * `tracks` is the played-and-upcoming list the drawer renders and it grows
   * as the radio runs, whereas this is the fixed catalogue. Empty means radio
   * has nothing to add and must degrade to a plain queue.
   */
  catalogue: PlayerTrack[];
  /** Shuffled catalogue ids not yet served this cycle. */
  bag: string[];
}

export interface QueueOptions {
  radio?: boolean;
  catalogue?: PlayerTrack[];
  rng?: () => number;
}

export function loadQueue(
  tracks: PlayerTrack[],
  startIndex = 0,
  opts: QueueOptions = {},
): QueueState {
  const index =
    tracks.length === 0 ? -1 : Math.min(Math.max(startIndex, 0), tracks.length - 1);
  const base: QueueState = {
    tracks,
    index,
    unplayable: [],
    radio: false,
    catalogue: opts.catalogue ?? [],
    bag: [],
  };
  return opts.radio ? setRadio(base, true, opts.rng) : base;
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

// --- radio ------------------------------------------------------------------

/**
 * Fisher-Yates, on a copy. `rng` is injectable so the tests can assert a
 * shuffle instead of merely tolerating one.
 *
 * `Math.random()` is the right default here: this orders songs, not secrets.
 * The H5 weak-randomness check in scripts/security-invariants.mjs scans only
 * api/ and lib/, and only when otp/token/secret appears in the same file.
 */
export function shuffleBag(ids: string[], rng: () => number = Math.random): string[] {
  const out = [...ids];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Catalogue ids worth serving: not already queued, not already refused. */
function freshIds(state: QueueState): string[] {
  const queued = new Set(state.tracks.map((t) => t.id));
  return state.catalogue
    .filter((t) => !queued.has(t.id) && !state.unplayable.includes(t.id))
    .map((t) => t.id);
}

export function setRadio(
  state: QueueState,
  on: boolean,
  rng: () => number = Math.random,
): QueueState {
  if (!on) return { ...state, radio: false, bag: [] };
  return { ...state, radio: true, bag: shuffleBag(freshIds(state), rng) };
}

function playableAhead(state: QueueState): number {
  let n = 0;
  for (let i = state.index + 1; i < state.tracks.length; i++) {
    if (isPlayable(state, i)) n++;
  }
  return n;
}

/**
 * Keeps RADIO_LOOKAHEAD playable tracks ahead of the index, appending from the
 * bag and reshuffling the whole catalogue once the bag empties — that refill is
 * what makes the radio endless on a small catalogue.
 *
 * The bound that matters: the bag is refilled at most once per call, so a
 * catalogue whose every track the engine has refused returns unchanged instead
 * of spinning. Same class of bug `step()` guards with its `k <= n` walk.
 */
export function topUp(state: QueueState, rng: () => number = Math.random): QueueState {
  if (!state.radio || state.catalogue.length === 0) return state;

  const byId = new Map(state.catalogue.map((t) => [t.id, t]));
  let tracks = state.tracks;
  let bag = state.bag;
  let ahead = playableAhead(state);
  let refilled = false;

  while (ahead < RADIO_LOOKAHEAD) {
    if (bag.length === 0) {
      if (refilled) break;
      refilled = true;
      bag = shuffleBag(
        state.catalogue
          .filter((t) => !state.unplayable.includes(t.id))
          .map((t) => t.id),
        rng,
      );
      if (bag.length === 0) break;
    }
    const [id, ...rest] = bag;
    bag = rest;
    if (state.unplayable.includes(id)) continue;
    const track = byId.get(id);
    if (!track) continue;
    tracks = [...tracks, track];
    ahead++;
  }

  if (tracks === state.tracks && bag === state.bag) return state;
  return trimHistory({ ...state, tracks, bag });
}

/**
 * Drops the oldest history once it exceeds RADIO_HISTORY, shifting the index
 * by the same amount so it keeps pointing at the same track. Returns the same
 * object when there is nothing to drop, so topUp stays a no-op by identity.
 */
function trimHistory(state: QueueState): QueueState {
  const excess = state.index - RADIO_HISTORY;
  if (excess <= 0) return state;
  return {
    ...state,
    tracks: state.tracks.slice(excess),
    index: state.index - excess,
  };
}

/**
 * The one entry point the provider calls to move forward. With radio off it is
 * exactly `nextIndex`, so there is a single code path through the provider
 * rather than a branch that can drift.
 */
export function advanceRadio(
  state: QueueState,
  rng: () => number = Math.random,
): { state: QueueState; index: number } {
  if (!state.radio) return { state, index: nextIndex(state) };
  const topped = topUp(state, rng);
  return { state: topped, index: nextIndex(topped) };
}
