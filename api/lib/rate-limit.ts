import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import crypto from 'node:crypto';

const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

function svc(): SupabaseClient {
    if (!url || !serviceKey) throw new Error('Supabase service config missing');
    return createClient(url, serviceKey, { auth: { persistSession: false } });
}

/**
 * Fixed-window rate limiter backed by public.api_rate_limits.
 *
 * Every unauthenticated endpoint that costs money (email sends, third-party
 * geo lookups, subprocess spawns) or that guards a secret (OTP checks) must be
 * behind this. Fails CLOSED: if the limiter itself errors we deny, because the
 * alternative is an open relay.
 *
 * Returns true when the call is allowed.
 */
export async function allow(
    scope: string,
    key: string,
    limit: number,
    windowMs: number,
): Promise<boolean> {
    const keyHash = crypto.createHash('sha256').update(`${scope}:${key}`).digest('hex');
    try {
        const sb = svc();
        const { data } = await sb
            .from('api_rate_limits')
            .select('count, window_start')
            .eq('scope', scope)
            .eq('key_hash', keyHash)
            .maybeSingle();

        const now = Date.now();
        if (!data || now - Date.parse(data.window_start) > windowMs) {
            const { error } = await sb.from('api_rate_limits').upsert(
                { scope, key_hash: keyHash, window_start: new Date(now).toISOString(), count: 1 },
                { onConflict: 'scope,key_hash' },
            );
            if (error) return false;
            return true;
        }

        if (data.count >= limit) return false;

        const { error } = await sb
            .from('api_rate_limits')
            .update({ count: data.count + 1 })
            .eq('scope', scope)
            .eq('key_hash', keyHash);
        return !error;
    } catch (e) {
        console.error('[rate-limit] failing closed:', e);
        return false;
    }
}

/**
 * Constant-time secret comparison for shared-secret headers (CRON_SECRET).
 * Fails closed when the expected secret is not configured, so an unset env var
 * can never be matched by sending the literal string "Bearer undefined".
 */
export function secretMatches(provided: string, expected: string | undefined): boolean {
    if (!expected) return false;
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

/** Cryptographically secure 6-digit numeric OTP. */
export function secureOtp(): string {
    return String(crypto.randomInt(100000, 1000000));
}
