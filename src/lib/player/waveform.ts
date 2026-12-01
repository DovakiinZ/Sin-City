/** The eight block heights a waveform bar can take, shortest first. */
export const WAVEFORM_BLOCKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const;

/** Beyond this, more bars cost render time and read as noise anyway. */
const MAX_BARS = 512;

/**
 * A per-track waveform signature.
 *
 * This is NOT audio analysis and cannot be: Web Audio cannot read a
 * cross-origin Spotify or YouTube iframe. It is a deterministic shape derived
 * from the track id, so a given song always draws the same signature — which is
 * the whole point. A random shape per render would read as noise and would make
 * the scrub bar look broken.
 *
 * FNV-1a hashes the seed, xorshift32 expands it, and a sine envelope keeps the
 * ends quieter than the middle so the result reads as a song rather than static.
 */
export function waveformLevels(seed: string, count: number): number[] {
  const n = Math.min(Math.trunc(count) || 0, MAX_BARS);
  if (n <= 0) return [];

  // FNV-1a over the seed.
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // A constant seed must not collapse xorshift to zero.
  if (h === 0) h = 0x9e3779b9;

  const levels: number[] = [];
  const span = Math.max(1, n - 1);
  for (let i = 0; i < n; i++) {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    h |= 0;
    const r = ((h >>> 0) % 1000) / 1000;
    const envelope = 0.4 + 0.6 * Math.sin(Math.PI * (i / span));
    const level = Math.floor(r * envelope * WAVEFORM_BLOCKS.length);
    levels.push(Math.max(0, Math.min(WAVEFORM_BLOCKS.length - 1, level)));
  }
  return levels;
}

/** The bar characters for a track, as one string. */
export function waveformString(seed: string, count: number): string {
  return waveformLevels(seed, count)
    .map((l) => WAVEFORM_BLOCKS[l])
    .join('');
}
