import type { EngineProgressPayload } from './types';

/** The unit an engine reports position and duration in. */
export type TimeUnit = 'ms' | 's';

/** A duration shorter than this is treated as "not reported yet". */
const MIN_TRUSTED_DURATION = 1;

/** How close to the end counts as finished. */
const END_TOLERANCE = 0.5;

function finite(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n;
}

/**
 * Converts one progress payload to seconds.
 *
 * The unit is a property of the engine and is applied to the WHOLE payload.
 * Deciding it per value — the original implementation sniffed each number
 * against a 10000 threshold — gave position and duration different scales for
 * the first 10 seconds of every Spotify track, so the end-of-track check fired
 * immediately and the queue skipped. Two fields of one payload must never be
 * scaled differently.
 */
export function normaliseProgress(
  rawPosition: unknown,
  rawDuration: unknown,
  unit: TimeUnit,
): EngineProgressPayload {
  const divisor = unit === 'ms' ? 1000 : 1;
  return {
    position: finite(rawPosition) / divisor,
    duration: finite(rawDuration) / divisor,
  };
}

/**
 * Whether playback has reached the end of the track.
 *
 * An unknown or implausibly short duration never ends a track: advancing the
 * queue on a duration the engine has not reported yet is precisely the bug
 * this guard exists to prevent.
 */
export function isTrackEnded(position: number, duration: number): boolean {
  if (!Number.isFinite(position) || !Number.isFinite(duration)) return false;
  if (duration < MIN_TRUSTED_DURATION) return false;
  return position >= duration - END_TOLERANCE;
}
