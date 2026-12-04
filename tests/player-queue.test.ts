import { describe, it, expect } from 'vitest';
import {
  loadQueue, markUnplayable, isPlayable,
  nextIndex, prevIndex, playableCount, currentTrack,
  shuffleBag, setRadio, topUp, advanceRadio, RADIO_LOOKAHEAD, RADIO_HISTORY,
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

// --- radio mode -------------------------------------------------------------

/**
 * A seeded generator, so a shuffle assertion is a fact rather than a flake.
 * Mulberry32: tiny, and good enough to exercise Fisher-Yates.
 */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const ten = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map(t);

describe('shuffleBag', () => {
  it('keeps every member', () => {
    const ids = ten.map((x) => x.id);
    const out = shuffleBag(ids, seeded(1));
    expect([...out].sort()).toEqual([...ids].sort());
  });

  it('does not mutate its input', () => {
    const ids = ten.map((x) => x.id);
    const copy = [...ids];
    shuffleBag(ids, seeded(2));
    expect(ids).toEqual(copy);
  });

  it('actually reorders a ten-item list', () => {
    const ids = ten.map((x) => x.id);
    expect(shuffleBag(ids, seeded(3))).not.toEqual(ids);
  });

  it('is deterministic for a given seed', () => {
    const ids = ten.map((x) => x.id);
    expect(shuffleBag(ids, seeded(7))).toEqual(shuffleBag(ids, seeded(7)));
  });

  it('handles empty and single-item lists', () => {
    expect(shuffleBag([], seeded(1))).toEqual([]);
    expect(shuffleBag(['a'], seeded(1))).toEqual(['a']);
  });
});

describe('setRadio', () => {
  it('is off by default', () => {
    expect(loadQueue(three).radio).toBe(false);
  });

  it('fills the bag from the catalogue minus what is already queued', () => {
    const state = loadQueue([t('a')], 0, { catalogue: ten });
    const on = setRadio(state, true, seeded(1));
    expect(on.radio).toBe(true);
    expect(on.bag).not.toContain('a');
    expect(on.bag.length).toBe(9);
  });

  it('clears the bag when switched off', () => {
    const on = setRadio(loadQueue([t('a')], 0, { catalogue: ten }), true, seeded(1));
    const off = setRadio(on, false, seeded(1));
    expect(off.radio).toBe(false);
    expect(off.bag).toEqual([]);
  });

  it('leaves the bag empty when there is no catalogue', () => {
    const on = setRadio(loadQueue(three), true, seeded(1));
    expect(on.radio).toBe(true);
    expect(on.bag).toEqual([]);
  });
});

describe('topUp', () => {
  it('does nothing when radio is off', () => {
    const state = loadQueue([t('a')], 0, { catalogue: ten });
    expect(topUp(state, seeded(1))).toBe(state);
  });

  it('appends a lookahead of tracks ahead of the index', () => {
    const on = setRadio(loadQueue([t('a')], 0, { catalogue: ten }), true, seeded(1));
    const full = topUp(on, seeded(1));
    expect(full.tracks.length).toBe(1 + RADIO_LOOKAHEAD);
    expect(full.tracks[0].id).toBe('a');
  });

  it('is a no-op once the lookahead is already satisfied', () => {
    const on = setRadio(loadQueue([t('a')], 0, { catalogue: ten }), true, seeded(1));
    const once = topUp(on, seeded(1));
    expect(topUp(once, seeded(1))).toBe(once);
  });

  it('never appends a track the engine has refused', () => {
    let state = setRadio(loadQueue([t('a')], 0, { catalogue: ten }), true, seeded(1));
    for (const id of ['b', 'c', 'd', 'e', 'f']) state = markUnplayable(state, id);
    const full = topUp(state, seeded(1));
    const appended = full.tracks.slice(1).map((x) => x.id);
    expect(appended).not.toContain('b');
    expect(appended).not.toContain('f');
  });

  it('reshuffles the bag once it empties, so playback never runs out', () => {
    // Three in the catalogue, a lookahead of five: the bag must refill.
    const on = setRadio(loadQueue([t('a')], 0, { catalogue: three }), true, seeded(1));
    const full = topUp(on, seeded(1));
    expect(full.tracks.length).toBeGreaterThan(three.length);
  });

  it('terminates when every catalogue track is unplayable', () => {
    let state = setRadio(loadQueue([t('a')], 0, { catalogue: ten }), true, seeded(1));
    for (const x of ten) state = markUnplayable(state, x.id);
    const out = topUp(state, seeded(1));
    expect(out.tracks.length).toBe(1);
  });

  it('terminates on an empty catalogue', () => {
    const on = setRadio(loadQueue([t('a')]), true, seeded(1));
    expect(topUp(on, seeded(1)).tracks.length).toBe(1);
  });
});

describe('topUp history trimming', () => {
  it('keeps the queue bounded over a long session', () => {
    let state = setRadio(loadQueue([t('a')], 0, { catalogue: ten }), true, seeded(1));
    for (let n = 0; n < 400; n++) {
      const out = advanceRadio(state, seeded(n));
      expect(out.index).not.toBe(-1);
      state = { ...out.state, index: out.index };
    }
    expect(state.tracks.length).toBeLessThanOrEqual(RADIO_HISTORY + RADIO_LOOKAHEAD + 2);
  });

  it('keeps the index pointing at the same track when it trims', () => {
    let state = setRadio(loadQueue([t('a')], 0, { catalogue: ten }), true, seeded(1));
    for (let n = 0; n < 100; n++) {
      const out = advanceRadio(state, seeded(n));
      state = { ...out.state, index: out.index };
      // The current track must survive every trim, or playback would jump.
      expect(currentTrack(state)).not.toBeNull();
    }
  });
});

describe('advanceRadio', () => {
  it('is exactly nextIndex when radio is off', () => {
    const state = loadQueue(three, 0);
    const out = advanceRadio(state, seeded(1));
    expect(out.index).toBe(nextIndex(state));
    expect(out.state).toBe(state);
  });

  it('keeps finding a next track at the end of a one-track queue', () => {
    const on = setRadio(loadQueue([t('a')], 0, { catalogue: ten }), true, seeded(1));
    const out = advanceRadio(on, seeded(1));
    expect(out.index).toBe(1);
    expect(out.state.tracks.length).toBeGreaterThan(1);
  });

  it('runs for many advances without stalling', () => {
    let state = setRadio(loadQueue([t('a')], 0, { catalogue: three }), true, seeded(5));
    for (let n = 0; n < 50; n++) {
      const out = advanceRadio(state, seeded(n));
      expect(out.index).not.toBe(-1);
      state = { ...out.state, index: out.index };
    }
  });

  it('reports -1 when radio is on but nothing is playable', () => {
    let state = setRadio(loadQueue([t('a')], 0, { catalogue: ten }), true, seeded(1));
    state = markUnplayable(state, 'a');
    for (const x of ten) state = markUnplayable(state, x.id);
    expect(advanceRadio(state, seeded(1)).index).toBe(-1);
  });
});
