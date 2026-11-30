import type { VercelRequest, VercelResponse } from '@vercel/node';
import { applyCors } from '../lib/cors.js';
import { allow } from '../lib/rate-limit.js';
import { getClientIP, hashIP } from '../lib/ip-utils.js';

/**
 * GIF search / trending, proxied so the Giphy key stays on the server.
 *
 * The key used to be read as VITE_GIPHY_API_KEY in GifPicker.tsx and
 * chat/MediaComposer.tsx. Anything VITE_-prefixed is inlined into the browser
 * bundle at build time, so the key was extractable from the published
 * JavaScript and the quota was spendable by anyone who looked. It now lives in
 * GIPHY_API_KEY (no VITE_ prefix) and never reaches the client.
 *
 * Set GIPHY_API_KEY in the Vercel project and delete VITE_GIPHY_API_KEY.
 */

const GIPHY_API_KEY = process.env.GIPHY_API_KEY || '';
const PER_IP_LIMIT = 120;           // searches per IP per hour
const RATING = 'pg-13';

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (applyCors(req, res, { methods: 'GET, OPTIONS' })) return;
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

    if (!GIPHY_API_KEY) {
        console.error('[giphy] GIPHY_API_KEY is not configured');
        return res.status(500).json({ error: 'GIF search is not configured' });
    }

    // Proxying someone else's paid quota on an unauthenticated route needs a cap.
    try {
        const ipHash = hashIP(getClientIP(req as never).ip);
        if (!(await allow('giphy', ipHash, PER_IP_LIMIT, 3600_000))) {
            return res.status(429).json({ error: 'Too many requests' });
        }
    } catch (e) {
        console.error('[giphy] rate limit check failed:', e);
        return res.status(500).json({ error: 'Server configuration error' });
    }

    const rawQ = Array.isArray(req.query.q) ? req.query.q[0] : req.query.q;
    const q = (rawQ || '').toString().trim().slice(0, 100);
    const rawLimit = Array.isArray(req.query.limit) ? req.query.limit[0] : req.query.limit;
    const limit = Math.min(Math.max(parseInt(String(rawLimit || '24'), 10) || 24, 1), 50);

    // Fixed hosts and an encoded query — the caller never influences the target.
    const url = q
        ? `https://api.giphy.com/v1/gifs/search?api_key=${GIPHY_API_KEY}`
          + `&q=${encodeURIComponent(q)}&rating=${RATING}&limit=${limit}`
        : `https://api.giphy.com/v1/gifs/trending?api_key=${GIPHY_API_KEY}`
          + `&rating=${RATING}&limit=${limit}`;

    try {
        const ctrl = new AbortController();
        const tid = setTimeout(() => ctrl.abort(), 6000);
        const upstream = await fetch(url, { signal: ctrl.signal });
        clearTimeout(tid);

        if (!upstream.ok) {
            // Never forward Giphy's body: it echoes the request, key included.
            console.error('[giphy] upstream error:', upstream.status);
            return res.status(502).json({ error: 'GIF search unavailable' });
        }

        const payload = await upstream.json() as { data?: unknown[] };
        const items = Array.isArray(payload.data) ? payload.data : [];

        // Return only the fields the pickers render, so the response cannot
        // smuggle anything else from upstream into the client.
        const data = items.map((raw) => {
            const g = raw as Record<string, any>;
            return {
                id: String(g.id ?? ''),
                title: typeof g.title === 'string' ? g.title.slice(0, 200) : '',
                images: {
                    fixed_height: { url: String(g.images?.fixed_height?.url ?? '') },
                    fixed_height_small: { url: String(g.images?.fixed_height_small?.url ?? '') },
                    original: { url: String(g.images?.original?.url ?? '') },
                },
            };
        }).filter((g) => g.id && g.images.fixed_height.url);

        res.setHeader('Cache-Control', 'public, max-age=300');
        return res.status(200).json({ data });
    } catch (e) {
        console.error('[giphy] fetch failed:', e);
        return res.status(502).json({ error: 'GIF search unavailable' });
    }
}
