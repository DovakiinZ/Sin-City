import { describe, it, expect } from 'vitest';
import { IDLE_LIMIT_MS, isIdleExpired } from '../src/lib/sessionIdle';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 1);

describe('isIdleExpired', () => {
  it('uses a 3 day limit', () => {
    expect(IDLE_LIMIT_MS).toBe(3 * DAY);
  });

  it('keeps a session that was active within the limit', () => {
    expect(isIdleExpired(NOW, NOW)).toBe(false);
    expect(isIdleExpired(NOW - 2 * DAY, NOW)).toBe(false);
    expect(isIdleExpired(NOW - 3 * DAY, NOW)).toBe(false); // exactly 3 days is still in
  });

  it('expires a session idle for longer than the limit', () => {
    expect(isIdleExpired(NOW - 3 * DAY - 1, NOW)).toBe(true);
    expect(isIdleExpired(NOW - 30 * DAY, NOW)).toBe(true);
  });

  it('does not expire when nothing was recorded yet', () => {
    // Sessions that existed before this feature have no timestamp: they start
    // counting from their next visit instead of being signed out at once.
    expect(isIdleExpired(null, NOW)).toBe(false);
    expect(isIdleExpired(Number.NaN, NOW)).toBe(false);
  });
});
