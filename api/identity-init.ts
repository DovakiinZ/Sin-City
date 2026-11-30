import type { VercelRequest, VercelResponse } from '@vercel/node';
import { randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { getClientIP, hashIP } from '../lib/ip-utils.js';
import { applyCors } from '../lib/cors.js';
import { allow } from '../lib/rate-limit.js';
import { lookupNetwork, toNetworkInfo } from '../lib/network.js';

const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

/**
 * IDENTITY INIT ENDPOINT
 * 
 * Core principle: Every request resolves to exactly ONE identity (user or anon)
 * 
 * This endpoint:
 * 1. Generates secure anon_token server-side (never client-generated)
 * 2. Captures real IP, user-agent, device, browser, OS, geo
 * 3. Returns only anon_token to client (never exposes raw IP)
 * 4. Implements soft-linking for returning visitors
 */

interface IdentityResponse {
    success: boolean;
    anon_token: string;
    anon_id: string;
    status: 'active' | 'blocked' | 'restricted';
    trust_score: number;
    is_new: boolean;
    match_type: 'token' | 'fingerprint' | 'soft_link' | 'created';

    // Geo data (safe for client)
    country: string;
    city: string;
}

// There is deliberately no _server_data field. The old shape carried real_ip,
// isp and the vpn/tor verdicts to the browser — the comment said "NEVER exposed
// to client" while the handler spread it straight into the JSON response.

function generateSecureToken(): string {
    return randomBytes(32).toString('hex');
}

export default async function handler(
    req: VercelRequest,
    res: VercelResponse
) {
    if (applyCors(req, res, { methods: 'POST, OPTIONS' })) return;

    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed. Use POST.' });
    }

    try {
        const body = req.body || {};
        const {
            anon_token,      // Existing token from client (if any)
            fingerprint,     // Browser fingerprint
            session_id,      // Browser session
            device_info,     // Device metadata
        } = body;

        // Extract IP
        const ipResult = getClientIP(req as any);
        const { ip, realIp, source, isPrivate } = ipResult;
        const ipHash = hashIP(ip);

        // This is the most expensive unauthenticated route in the API: every
        // call does two third-party geo lookups and a service-role write via
        // resolve_anon_identity. guest-init was capped and this was not.
        if (!isPrivate && !(await allow('identity-init', ipHash, 60, 3600_000))) {
            return res.status(429).json({ success: false, error: 'Too many requests' });
        }

        // Get geo data (skip for private IPs)
        let country = 'Unknown';
        let city = 'Unknown';
        let isp = 'Unknown';
        let vpnDetected = false;
        let torDetected = false;
        let proxyDetected = false;
        let hostingDetected = false;
        let mobileDetected = false;
        let networkInfo: Record<string, any> = { country, city, isp, providers: [] };

        if (!isPrivate) {
            const geo = await lookupNetwork(ip, req.headers);
            country = geo.country;
            city = geo.city;
            isp = geo.isp;
            proxyDetected = geo.proxy;
            hostingDetected = geo.hosting;
            mobileDetected = geo.mobile;
            vpnDetected = geo.vpn_detected;
            torDetected = geo.tor_detected;
            networkInfo = toNetworkInfo(geo);
        } else {
            country = 'Local';
            city = 'Development';
            isp = 'localhost';
            networkInfo = { country, city, isp, providers: [] };
        }

        // =====================================================================
        // IDENTITY RESOLUTION
        // Resolved HERE, with the service key. These parameters (real IP, ip
        // hash, ISP, VPN/Tor verdicts) are abuse-control signals: handing them
        // to the browser so it could pass them into resolve_anon_identity let
        // any visitor set vpn_detected=false, attribute their activity to
        // someone else's IP, or pick an ip_hash that evaded rate limits and IP
        // bans. The browser now only learns the outcome.
        // =====================================================================

        const response: IdentityResponse = {
            success: true,
            anon_token: anon_token || generateSecureToken(), // Generate new if not provided
            anon_id: '', // Will be filled by resolve_anon_identity RPC
            status: 'active',
            trust_score: 50,
            is_new: !anon_token, // New if no token provided
            match_type: anon_token ? 'token' : 'created',
            country,
            city,
        };

        // Resolve the identity server-side with the service key.
        if (!supabaseUrl || !supabaseServiceKey) {
            console.error('[identity-init] Supabase service config missing');
            return res.status(500).json({ success: false, error: 'Server configuration error' });
        }
        let identity: Record<string, unknown> | null = null;
        try {
            const sb = createClient(supabaseUrl, supabaseServiceKey, { auth: { persistSession: false } });
            const { data, error } = await sb.rpc('resolve_anon_identity', {
                p_anon_token: typeof anon_token === 'string' && anon_token.length <= 128 ? anon_token : null,
                p_fingerprint: typeof fingerprint === 'string' && fingerprint.length <= 256 ? fingerprint : null,
                p_session_id: typeof session_id === 'string' && session_id.length <= 128 ? session_id : null,
                p_device_info: device_info && typeof device_info === 'object' ? device_info : {},
                p_ip_address: realIp, // server-observed, never client-supplied
                p_ip_hash: ipHash,
                p_country: country,
                p_city: city,
                p_isp: isp,
                p_vpn_detected: vpnDetected,
                p_tor_detected: torDetected,
                p_legacy_guest_id: typeof body.legacy_guest_id === 'string' ? body.legacy_guest_id : null,
            });
            if (error) throw error;
            identity = data || null;
        } catch (e) {
            console.error('[identity-init] resolve_anon_identity failed:', e);
            return res.status(502).json({ success: false, error: 'Identity resolution failed' });
        }

        // Return only the resolved outcome plus client-safe geo.
        return res.status(200).json({
            ...response,
            anon_token: (identity?.anon_token as string) || response.anon_token,
            // Rich network profile (safe subset for client persistence)
            proxy_detected: proxyDetected,
            hosting_detected: hostingDetected,
            mobile_detected: mobileDetected,
            network_info: networkInfo,
            identity,
        });

    } catch (error) {
        console.error('[identity-init] Error:', error);
        return res.status(500).json({
            success: false,
            error: 'Failed to initialize identity',
        });
    }
}
