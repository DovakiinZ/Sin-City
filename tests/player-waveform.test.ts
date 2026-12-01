import { describe, it, expect } from 'vitest';
import { WAVEFORM_BLOCKS, waveformLevels } from '../src/lib/player/waveform';

/**
 * The dock's scrub bar is a per-track signature, NOT audio analysis — Web Audio
 * cannot read a cross-origin Spotify or YouTube iframe. It therefore has to be
 * deterministic: the same track must draw the same shape on every play, every
 * reload and every visitor's screen, or it reads as random noise.
 */
describe('waveformLevels — determinism', () => {
  it('returns the same shape for the same seed', () => {
    const a = waveformLevels('3n3Ppam7vgaVa1iaRUc9Lp', 48);
    const b = waveformLevels('3n3Ppam7vgaVa1iaRUc9Lp', 48);
    expect(a).toEqual(b);
  });

  it('returns a different shape for a different seed', () => {
    const a = waveformLevels('3n3Ppam7vgaVa1iaRUc9Lp', 48);
    const b = waveformLevels('0VjIjW4GlUZAMYd2vXMi3b', 48);
    expect(a).not.toEqual(b);
  });

  it('is stable across many calls', () => {
    const first = waveformLevels('fJ9rUzIMcZQ', 32);
    for (let i = 0; i < 20; i++) {
      expect(waveformLevels('fJ9rUzIMcZQ', 32)).toEqual(first);
    }
  });
});

describe('waveformLevels — shape', () => {
  it('returns exactly the requested number of bars', () => {
    expect(waveformLevels('seed', 60)).toHaveLength(60);
    expect(waveformLevels('seed', 1)).toHaveLength(1);
  });

  it('only produces integer levels that index WAVEFORM_BLOCKS', () => {
    const levels = waveformLevels('fJ9rUzIMcZQ', 200);
    for (const l of levels) {
      expect(Number.isInteger(l)).toBe(true);
      expect(l).toBeGreaterThanOrEqual(0);
      expect(l).toBeLessThan(WAVEFORM_BLOCKS.length);
      expect(WAVEFORM_BLOCKS[l]).toBeTypeOf('string');
    }
  });

  it('is not flat — a constant bar would read as a plain progress bar', () => {
    const levels = waveformLevels('0VjIjW4GlUZAMYd2vXMi3b', 60);
    expect(new Set(levels).size).toBeGreaterThan(3);
  });

  it('is quieter at the edges than in the middle, like a song', () => {
    // The envelope scales the ceiling, not the value, so any single seed can
    // legitimately draw a quiet middle — measured at ~1 seed in 100. The
    // property is therefore asserted over the distribution, which is what the
    // envelope actually shapes: mean edge ~1.5 vs mean middle ~3.5.
    const avg = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
    const edges: number[] = [];
    const middles: number[] = [];
    for (let s = 0; s < 60; s++) {
      const levels = waveformLevels(`seed-${s}`, 90);
      edges.push(avg([...levels.slice(0, 10), ...levels.slice(-10)]));
      middles.push(avg(levels.slice(40, 50)));
    }
    expect(avg(middles)).toBeGreaterThan(avg(edges) * 1.5);
  });
});

describe('waveformLevels — degenerate input', () => {
  it('returns an empty array for a non-positive count', () => {
    expect(waveformLevels('seed', 0)).toEqual([]);
    expect(waveformLevels('seed', -5)).toEqual([]);
  });

  it('truncates a fractional count', () => {
    expect(waveformLevels('seed', 10.7)).toHaveLength(10);
  });

  it('handles an empty seed without throwing', () => {
    const levels = waveformLevels('', 20);
    expect(levels).toHaveLength(20);
    expect(levels).toEqual(waveformLevels('', 20));
  });

  it('caps an absurd count rather than hanging the render', () => {
    expect(waveformLevels('seed', 100_000).length).toBeLessThanOrEqual(512);
  });
});
