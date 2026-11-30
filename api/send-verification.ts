import type { VercelRequest, VercelResponse } from '@vercel/node';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { applyCors } from '../lib/cors.js';
import { allow, secureOtp } from '../lib/rate-limit.js';
import { getClientIP, hashIP } from '../lib/ip-utils.js';

// Initialize Supabase client
const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

const supabase = createClient(supabaseUrl, supabaseServiceKey);

// Resend API for sending emails
const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
// Use Resend's test sender if no custom domain is configured
const FROM_EMAIL = process.env.FROM_EMAIL || 'Sin City <onboarding@resend.dev>';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Abuse budgets. This endpoint spends real money and real sender reputation on
// behalf of an unauthenticated caller, so it is capped on both axes.
const PER_IP_LIMIT = 5;              // sends per IP per hour
const PER_GUEST_LIMIT = 5;           // sends per guest row per day
const RESEND_COOLDOWN_MS = 60_000;   // between two sends for the same guest

// Hash OTP for storage
function hashOTP(otp: string): string {
    return crypto.createHash('sha256').update(otp).digest('hex');
}

// Email validation
function isValidEmail(email: string): boolean {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email);
}

// Send email via Resend - returns error message or null on success
async function sendEmail(to: string, otp: string): Promise<string | null> {
    if (!RESEND_API_KEY) {
        return 'RESEND_API_KEY not configured';
    }

    try {
        const response = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${RESEND_API_KEY}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                from: FROM_EMAIL,
                to: [to],
                subject: 'Your Sin City Verification Code',
                html: `
                    <div style="font-family: monospace; background: #0a0a0a; color: #22c55e; padding: 40px; max-width: 500px; margin: 0 auto;">
                        <h1 style="color: #22c55e; border-bottom: 1px solid #22c55e; padding-bottom: 20px;">
                            Sin City Verification
                        </h1>
                        <p style="font-size: 16px; line-height: 1.6;">
                            Your verification code is:
                        </p>
                        <div style="background: #1a1a1a; border: 2px solid #22c55e; padding: 20px; text-align: center; margin: 20px 0;">
                            <span style="font-size: 32px; letter-spacing: 8px; color: #22c55e; font-weight: bold;">
                                ${otp}
                            </span>
                        </div>
                        <p style="font-size: 14px; color: #888;">
                            This code expires in 10 minutes.<br>
                            If you didn't request this, you can ignore this email.
                        </p>
                        <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #333; font-size: 12px; color: #666;">
                            Sin City - Anonymous Posting Platform
                        </div>
                    </div>
                `,
            }),
        });

        if (!response.ok) {
            const error = await response.json().catch(() => ({})) as { message?: string };
            console.error('Resend API error:', error);
            return `Resend error: ${error.message || JSON.stringify(error)}`;
        }

        return null; // success
    } catch (error: any) {
        console.error('Email send error:', error);
        return `Email send failed: ${error.message || 'Unknown error'}`;
    }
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
        const { guest_id, email } = req.body || {};

        // Validate inputs
        if (!guest_id || typeof guest_id !== 'string' || !UUID_RE.test(guest_id)) {
            return res.status(400).json({ error: 'Guest ID required' });
        }

        if (!email || typeof email !== 'string' || !isValidEmail(email)) {
            return res.status(400).json({ error: 'Valid email required' });
        }

        // Check if env vars are configured
        if (!supabaseUrl || !supabaseServiceKey) {
            console.error('Missing Supabase config:', { supabaseUrl: !!supabaseUrl, supabaseServiceKey: !!supabaseServiceKey });
            return res.status(500).json({ error: 'Server configuration error' });
        }

        if (!RESEND_API_KEY) {
            console.error('Missing RESEND_API_KEY');
            return res.status(500).json({ error: 'Server configuration error' });
        }

        // --- Abuse controls -------------------------------------------------
        // Without these, anyone could POST an arbitrary UUID plus any address
        // and have us mail a Sin City branded message to it, at our cost.
        const ipHash = hashIP(getClientIP(req as any).ip);
        if (!(await allow('send-verification:ip', ipHash, PER_IP_LIMIT, 3600_000))) {
            return res.status(429).json({ error: 'Too many requests. Try again later.' });
        }

        // The guest row must actually exist — a random UUID is not a ticket to
        // send mail. Also enforces the per-guest cooldown and daily cap.
        const { data: guest, error: lookupError } = await supabase
            .from('guests')
            .select('id, email_sent_at')
            .eq('id', guest_id)
            .maybeSingle();

        if (lookupError) {
            console.error('Guest lookup error:', lookupError);
            return res.status(500).json({ error: 'Could not send verification code' });
        }
        if (!guest) {
            // Generic response: do not confirm whether the id exists.
            return res.status(400).json({ error: 'Could not send verification code' });
        }

        if (guest.email_sent_at && Date.now() - Date.parse(guest.email_sent_at) < RESEND_COOLDOWN_MS) {
            return res.status(429).json({ error: 'Please wait a minute before requesting another code.' });
        }
        if (!(await allow('send-verification:guest', guest_id, PER_GUEST_LIMIT, 86_400_000))) {
            return res.status(429).json({ error: 'Too many codes requested. Try again tomorrow.' });
        }

        // Generate OTP (CSPRNG — Math.random() is predictable from prior output)
        const otp = secureOtp();
        const otpHash = hashOTP(otp);

        const { error: dbError } = await supabase
            .from('guests')
            .update({
                email: email,
                verification_code_hash: otpHash,
                verification_expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
                verification_attempts: 0,
                email_sent_at: new Date().toISOString()
            })
            .eq('id', guest_id);

        if (dbError) {
            // Never echo the database error to the client.
            console.error('Database error:', dbError);
            return res.status(500).json({ error: 'Could not send verification code' });
        }

        // Send email
        const emailError = await sendEmail(email, otp);

        if (emailError) {
            console.error('[send-verification]', emailError);
            return res.status(502).json({ error: 'Could not send verification code' });
        }

        return res.status(200).json({
            success: true,
            message: 'Verification code sent to your email',
        });

    } catch (error: any) {
        console.error('Send verification error:', error);
        return res.status(500).json({ error: 'Internal error' });
    }
}
