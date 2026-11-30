/**
 * Origin allowlist for the API. Previously every endpoint sent
 * `Access-Control-Allow-Origin: *`, which let any site on the internet script
 * calls against them (including the authenticated ones, since they also
 * allowed the Authorization header). Only our own origins are reflected now.
 */
const STATIC_ORIGINS = [
    'https://cicada.city',
    'https://www.cicada.city',
    'http://localhost:3000',
    'http://localhost:5173',
    'http://localhost:8080',
];

function isAllowed(origin: string): boolean {
    if (STATIC_ORIGINS.includes(origin)) return true;
    if (process.env.APP_URL && origin === process.env.APP_URL) return true;
    // Vercel preview deployments for this project.
    return /^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(origin);
}

/**
 * Apply CORS headers. Returns true if the caller should stop (preflight).
 */
export function applyCors(
    req: { method?: string; headers: Record<string, string | string[] | undefined> },
    res: {
        setHeader: (k: string, v: string) => void;
        status: (c: number) => { end: () => unknown };
    },
    opts: { methods: string; allowAuth?: boolean } = { methods: 'POST, OPTIONS' },
): boolean {
    const raw = req.headers['origin'];
    const origin = Array.isArray(raw) ? raw[0] : raw || '';

    if (origin && isAllowed(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', opts.methods);
    res.setHeader(
        'Access-Control-Allow-Headers',
        opts.allowAuth ? 'Content-Type, Authorization' : 'Content-Type',
    );
    res.setHeader('Access-Control-Max-Age', '86400');

    if (req.method === 'OPTIONS') {
        res.status(204).end();
        return true;
    }
    return false;
}
