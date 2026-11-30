import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.VITE_SUPABASE_URL || '';
const supabaseKey = process.env.VITE_SUPABASE_ANON_KEY || '';

// Only our own hosts may appear in the og:url / redirect Location. Anything
// else in the Host header is a spoofing attempt, so fall back to the canonical
// domain rather than echoing it back.
const ALLOWED_HOSTS = new Set([
    'cicada.city',
    'www.cicada.city',
    'localhost:3000',
    'localhost:8080',
    'localhost:5173',
]);
const CANONICAL_ORIGIN = process.env.APP_URL || 'https://cicada.city';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Slugs are produced by slugify(): lowercase alphanumerics and hyphens only.
const SLUG_RE = /^[a-z0-9-]{1,200}$/;

function resolveOrigin(req: VercelRequest): string {
    const host = String(req.headers['host'] || '');
    if (!ALLOWED_HOSTS.has(host) && !host.endsWith('.vercel.app')) return CANONICAL_ORIGIN;
    const protocol = host.startsWith('localhost') ? 'http' : 'https';
    return `${protocol}://${host}`;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
    const { slug } = req.query;
    const rawSlug = Array.isArray(slug) ? slug[0] : slug || '';

    const origin = resolveOrigin(req);

    // Reject anything that is not a bare id/slug before it reaches a query or
    // the response body. This closes both the PostgREST `.or()` filter
    // injection and the HTML injection in the tags below.
    const isUuid = UUID_RE.test(rawSlug);
    const isSlug = SLUG_RE.test(rawSlug);
    if (!isUuid && !isSlug) {
        return res.redirect(302, `${origin}/`);
    }
    const postSlug = rawSlug;

    // Detect social media crawlers
    const userAgent = String(req.headers['user-agent'] || '');
    const isBot = /twitterbot|facebookexternalhit|linkedinbot|slackbot|telegrambot|whatsapp|discordbot/i.test(userAgent);

    if (!isBot) {
        // Not a crawler, redirect to the SPA
        return res.redirect(302, `${origin}/post/${encodeURIComponent(postSlug)}`);
    }

    // Default values
    let title = 'Sin City';
    let description = "A terminal-style blog and Bassam's thoughts";
    const image = `${origin}/images/moth-logo.png`;

    // Fetch post data from Supabase. Separate equality filters — never a
    // string-built `.or()` with request input in it.
    try {
        if (supabaseUrl && supabaseKey) {
            const supabase = createClient(supabaseUrl, supabaseKey);
            const query = supabase.from('posts').select('title, content');
            const { data: post } = isUuid
                ? await query.eq('id', postSlug).maybeSingle()
                : await query.eq('slug', postSlug).maybeSingle();

            if (post) {
                title = post.title || title;
                // Extract first 150 chars of content as description
                const plainText = (post.content || '').replace(/<[^>]*>/g, '').substring(0, 150);
                description = plainText || description;
            }
        }
    } catch (error) {
        console.error('Error fetching post for OG:', error);
    }

    const postUrl = `${origin}/post/${encodeURIComponent(postSlug)}`;

    // Return HTML with Open Graph meta tags. Every interpolation is escaped.
    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>${escapeHtml(title)} | Sin City</title>

  <!-- Open Graph / Facebook -->
  <meta property="og:type" content="article" />
  <meta property="og:url" content="${escapeHtml(postUrl)}" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:image" content="${escapeHtml(image)}" />
  <meta property="og:site_name" content="Sin City" />

  <!-- Twitter -->
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:site" content="@Collapsingz" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  <meta name="twitter:image" content="${escapeHtml(image)}" />

  <!-- Redirect browsers to the actual page -->
  <meta http-equiv="refresh" content="0;url=${escapeHtml(postUrl)}" />
</head>
<body>
  <p>Redirecting to <a href="${escapeHtml(postUrl)}">${escapeHtml(title)}</a>...</p>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.status(200).send(html);
}

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}
