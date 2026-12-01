// Idle sign-out: a signed-in browser that has not had the site open for
// IDLE_LIMIT_MS is signed out and must log in again.
//
// This is enforced in the browser, per device. It protects a shared or
// forgotten device; it is not a server-side guarantee (Supabase's own
// "inactivity timeout" session setting is the server-side equivalent).

export const IDLE_LIMIT_MS = 3 * 24 * 60 * 60 * 1000; // 3 days

const LAST_ACTIVE_KEY = "sc_last_active";

/** Pure rule: has more than `limit` passed since `lastActive`? */
export function isIdleExpired(lastActive: number | null, now: number, limit = IDLE_LIMIT_MS): boolean {
    if (lastActive === null || !Number.isFinite(lastActive)) return false; // nothing recorded yet
    return now - lastActive > limit;
}

export function readLastActive(): number | null {
    try {
        const raw = localStorage.getItem(LAST_ACTIVE_KEY);
        if (!raw) return null;
        const n = Number(raw);
        return Number.isFinite(n) ? n : null;
    } catch {
        return null;
    }
}

/** Marks the user as active right now. */
export function touchLastActive(): void {
    try { localStorage.setItem(LAST_ACTIVE_KEY, String(Date.now())); } catch { /* ignore */ }
}

export function clearLastActive(): void {
    try { localStorage.removeItem(LAST_ACTIVE_KEY); } catch { /* ignore */ }
}

/** True when this device's session has been idle for longer than the limit. */
export function sessionIsIdle(): boolean {
    return isIdleExpired(readLastActive(), Date.now());
}
