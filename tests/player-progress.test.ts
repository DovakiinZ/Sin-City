import { describe, it, expect } from 'vitest';
import { normaliseProgress, isTrackEnded } from '../src/lib/player/progress';

/**
 * Regression: Spotify tracks auto-skipped within a fraction of a second.
 *
 * The first implementation decided "is this milliseconds?" per value, with a
 * 10000 threshold. Spotify reports ms, so a 222s track gave
 * duration 222000 -> 222 (divided) but position 2000 -> 2000 (NOT divided,
 * being under the threshold). The end-of-track check then saw
 * 2000 >= 221.6 and fired 'ended' on the second update of every track.
 *
 * The unit is now a property of the engine, applied to the whole payload, so
 * the two fields can never disagree.
 */
describe('normaliseProgress — milliseconds (Spotify)', () => {
  it('scales BOTH fields, so early positions do not exceed the duration', () => {
    const p = normaliseProgress(2000, 222000, 'ms');
    expect(p.position).toBeCloseTo(2);
    expect(p.duration).toBeCloseTo(222);
    expect(p.position).toBeLessThan(p.duration);
  });

  it('keeps a sub-second position below the duration', () => {
    const p = normaliseProgress(500, 222000, 'ms');
    expect(p.position).toBeCloseTo(0.5);
    expect(p.duration).toBeCloseTo(222);
    expect(isTrackEnded(p.position, p.duration)).toBe(false);
  });

  it('handles the start of a track', () => {
    expect(normaliseProgress(0, 222000, 'ms')).toEqual({ position: 0, duration: 222 });
  });

  it('still recognises the genuine end of a track', () => {
    const p = normaliseProgress(221_900, 222_000, 'ms');
    expect(isTrackEnded(p.position, p.duration)).toBe(true);
  });
});

describe('normaliseProgress — seconds (YouTube)', () => {
  it('passes seconds through untouched', () => {
    const p = normaliseProgress(5, 222, 's');
    expect(p).toEqual({ position: 5, duration: 222 });
  });

  it('does not divide a long track reported in seconds', () => {
    // A 1000-second track is 16 minutes. The old duration-sniffing heuristic
    // would have mangled this; an explicit unit cannot.
    expect(normaliseProgress(10, 1000, 's')).toEqual({ position: 10, duration: 1000 });
  });
});

describe('normaliseProgress — junk input', () => {
  it('coerces undefined and NaN to zero', () => {
    expect(normaliseProgress(undefined, undefined, 'ms')).toEqual({ position: 0, duration: 0 });
    expect(normaliseProgress(NaN, NaN, 'ms')).toEqual({ position: 0, duration: 0 });
  });

  it('clamps negatives to zero', () => {
    expect(normaliseProgress(-5000, -1000, 'ms')).toEqual({ position: 0, duration: 0 });
  });

  it('ignores non-numeric values', () => {
    expect(normaliseProgress('abc', {}, 'ms')).toEqual({ position: 0, duration: 0 });
  });
});

describe('isTrackEnded', () => {
  it('is false early in a track', () => {
    expect(isTrackEnded(2, 222)).toBe(false);
  });

  it('is true within half a second of the end', () => {
    expect(isTrackEnded(221.7, 222)).toBe(true);
  });

  it('is true past the end', () => {
    expect(isTrackEnded(230, 222)).toBe(true);
  });

  it('is false when the duration is unknown', () => {
    // An unreported duration must never end a track — that was the shape of
    // the original bug, where a bogus comparison advanced the queue.
    expect(isTrackEnded(0, 0)).toBe(false);
    expect(isTrackEnded(5, 0)).toBe(false);
  });

  it('is false for an implausibly short duration', () => {
    expect(isTrackEnded(0.4, 0.5)).toBe(false);
  });
});
