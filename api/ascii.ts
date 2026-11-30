import { IncomingMessage, ServerResponse } from 'http';
import Busboy from 'busboy';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { allow } from '../lib/rate-limit.js';
import { getClientIP, hashIP } from '../lib/ip-utils.js';

export const config = {
    runtime: 'nodejs',
};

// This endpoint is unauthenticated, writes to disk and spawns a subprocess.
// Without these caps a single client can fill /tmp and pin the function.
const MAX_FILE_BYTES = 8 * 1024 * 1024; // 8 MB
const PER_IP_LIMIT = 30;                // conversions per IP per hour
const ALLOWED_MIME = /^image\/(jpeg|png|gif|webp|bmp|tiff)$/i;

const ALLOWED_ORIGINS = new Set([
    'https://cicada.city',
    'https://www.cicada.city',
    'http://localhost:3000',
    'http://localhost:5173',
    'http://localhost:8080',
]);

function corsOrigin(req: IncomingMessage): string | null {
    const origin = Array.isArray(req.headers.origin) ? req.headers.origin[0] : req.headers.origin;
    if (!origin) return null;
    if (ALLOWED_ORIGINS.has(origin)) return origin;
    if (process.env.APP_URL && origin === process.env.APP_URL) return origin;
    if (/^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(origin)) return origin;
    return null;
}

function json(res: ServerResponse, status: number, body: unknown) {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
    const origin = corsOrigin(req);
    if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        res.statusCode = 204;
        res.end();
        return;
    }

    if (req.method !== 'POST') {
        res.statusCode = 405;
        res.end('Method Not Allowed');
        return;
    }

    try {
        const ipHash = hashIP(getClientIP(req as never).ip);
        if (!(await allow('ascii', ipHash, PER_IP_LIMIT, 3600_000))) {
            return json(res, 429, { error: 'Too many requests', fallback: true });
        }
    } catch (e) {
        console.error('[ascii] rate limit check failed:', e);
        return json(res, 500, { error: 'Server configuration error', fallback: true });
    }

    const busboy = Busboy({
        headers: req.headers,
        limits: { files: 1, fileSize: MAX_FILE_BYTES, fields: 5 },
    });

    // Random suffix: Date.now() alone collides between concurrent invocations,
    // so two in-flight requests could read/unlink each other's temp file.
    const tmpFile = path.join(os.tmpdir(), `input-${crypto.randomBytes(12).toString('hex')}.img`);
    let fileWritten = false;
    let tooLarge = false;
    let rejectedType = false;
    let finished = false;

    const cleanup = () => {
        try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
    };

    busboy.on('file', (_fieldname, file, info) => {
        if (!ALLOWED_MIME.test(info?.mimeType || '')) {
            rejectedType = true;
            file.resume(); // drain without writing to disk
            return;
        }
        const writeStream = fs.createWriteStream(tmpFile);
        file.pipe(writeStream);

        file.on('limit', () => {
            tooLarge = true;
            writeStream.destroy();
        });

        writeStream.on('close', () => {
            if (!tooLarge) fileWritten = true;
        });
    });

    busboy.on('finish', () => {
        if (finished) return;
        finished = true;

        if (rejectedType) {
            cleanup();
            return json(res, 415, { error: 'Unsupported image type', fallback: true });
        }
        if (tooLarge) {
            cleanup();
            return json(res, 413, { error: 'Image too large (max 8 MB)', fallback: true });
        }
        if (!fileWritten) {
            cleanup();
            return json(res, 400, { error: 'No file uploaded' });
        }

        const binaryPath = path.join(process.cwd(), 'bin', 'jp2a');

        // Check if binary exists
        if (!fs.existsSync(binaryPath)) {
            console.warn('jp2a binary not found at', binaryPath);
            cleanup();
            return json(res, 500, { error: 'Binary not found', fallback: true });
        }

        // Execute jp2a. Args are fixed and the path is server-generated, so
        // nothing attacker-controlled reaches the argv; maxBuffer bounds the
        // output a crafted image could produce.
        execFile(binaryPath, [
            '--width=120',
            '--background=dark',
            '--invert',
            '--colors=off',
            tmpFile
        ], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
            cleanup();

            if (error) {
                console.error('jp2a error:', error);
                return json(res, 500, { error: 'Execution failed', fallback: true });
            }

            return json(res, 200, { ascii: stdout });
        });
    });

    busboy.on('error', (err) => {
        console.error('Busboy error:', err);
        cleanup();
        if (finished) return;
        finished = true;
        json(res, 500, { error: 'Upload parsing failed', fallback: true });
    });

    req.on('aborted', cleanup);
    req.pipe(busboy);
}
