import type { VercelRequest, VercelResponse } from '@vercel/node';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { applyCors } from '../lib/cors.js';
import { allow } from '../lib/rate-limit.js';
import { getClientIP, hashIP } from '../lib/ip-utils.js';

// Initialize Supabase client
const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

const supabase = createClient(supabaseUrl, supabaseServiceKey);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A 6-digit code is only 10^6 wide. verify_guest_code caps attempts per guest
// row, but an attacker who can rotate guest ids would still get unlimited
// guesses, so the IP is capped independently here.
const PER_IP_ATTEMPTS = 20;      // per 10 minutes
const PER_GUEST_ATTEMPTS = 10;   // per 10 minutes

// Hash OTP for comparison
function hashOTP(otp: string): string {
    return crypto.createHash('sha256').update(otp).digest('hex');
}

export default async function handler(
    req: VercelRequest,
    res: VercelResponse
) {
    if (applyCors(req, res, { methods: 'POST, OPTIONS' })) return;

    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    try {
        const { guest_id, code } = req.body || {};

        // Validate inputs
        if (!guest_id || typeof guest_id !== 'string' || !UUID_RE.test(guest_id)) {
            return res.status(400).json({ error: 'Guest ID required' });
        }

        if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
            return res.status(400).json({ error: 'Valid 6-digit code required' });
        }

        const ipHash = hashIP(getClientIP(req as any).ip);
        if (!(await allow('verify-code:ip', ipHash, PER_IP_ATTEMPTS, 600_000))) {
            return res.status(429).json({ error: 'Too many attempts. Try again later.' });
        }
        if (!(await allow('verify-code:guest', guest_id, PER_GUEST_ATTEMPTS, 600_000))) {
            return res.status(429).json({ error: 'Too many attempts. Request a new code.' });
        }

        // Hash the provided code
        const codeHash = hashOTP(code);

        // Verify against database
        const { data, error: dbError } = await supabase.rpc('verify_guest_code', {
            p_guest_id: guest_id,
            p_code_hash: codeHash,
        });

        if (dbError) {
            console.error('Database error:', dbError);
            return res.status(500).json({ error: 'Verification failed' });
        }

        const result = data?.[0] || { success: false, message: 'Verification failed', trust_score: 0 };

        if (result.success) {
            return res.status(200).json({
                success: true,
                message: result.message,
                trust_score: result.trust_score,
                verified: true,
            });
        } else {
            return res.status(400).json({
                success: false,
                message: result.message,
                verified: false,
            });
        }

    } catch (error) {
        console.error('Verify code error:', error);
        return res.status(500).json({ error: 'Internal server error' });
    }
}
