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
