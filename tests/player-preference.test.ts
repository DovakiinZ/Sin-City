import { describe, it, expect } from 'vitest';
import { parseRadio } from '../src/lib/player/preference';

describe('parseRadio', () => {
  it('reads a stored preference', () => {
    expect(parseRadio('1')).toBe(true);
    expect(parseRadio('0')).toBe(false);
  });

  it('reports null when nothing is stored', () => {
    expect(parseRadio(null)).toBeNull();
  });

  it('treats a corrupt value as unset, not as false', () => {
    // Falling back to the caller's default matters: a hand-edited or
    // half-written value must not permanently disable autostart.
    expect(parseRadio('')).toBeNull();
    expect(parseRadio('true')).toBeNull();
    expect(parseRadio('yes')).toBeNull();
  });
});
