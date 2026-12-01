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
