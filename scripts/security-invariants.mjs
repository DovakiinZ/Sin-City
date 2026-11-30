#!/usr/bin/env node
/**
 * Asserts the security invariants established by the 2026-11-30 audit.
 *
 * Generic CI would not have caught most of what that audit found, because the
 * findings were not type errors or test failures — they were a missing `TO`
 * clause, a `VITE_` prefix, a helper in the wrong directory. Each check below
 * corresponds to a specific hole that was actually live in this repo, so a
 * failure here means that exact hole is being reopened.
 *
 * Run: npm run check:security
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const notes = [];

const fail = (check, detail) => failures.push({ check, detail });

function walk(dir, exts, out = []) {
  let entries;
  try { entries = readdirSync(join(ROOT, dir)); } catch { return out; }
  for (const e of entries) {
    const rel = `${dir}/${e}`;
    if (statSync(join(ROOT, rel)).isDirectory()) walk(rel, exts, out);
    else if (exts.some((x) => e.endsWith(x))) out.push(rel);
  }
  return out;
}
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

// Comments describe these hazards all over the codebase (deliberately — the
// fixes are annotated). Matching them would make this checker cry wolf, and a
// checker that cries wolf gets ignored, so prose is stripped before matching.
const stripJsComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, '')      // block comments
   .replace(/^\s*\/\/.*$/gm, '')          // whole-line // comments
   .replace(/\s\/\/.*$/gm, '');           // trailing // comments
const stripSqlComments = (s) =>
  s.replace(/^\s*--.*$/gm, '').replace(/\s--.*$/gm, '');

// --- C1: every dangerouslySetInnerHTML goes through src/lib/sanitize.ts ------
// Post bodies render through decodeHtml(), which un-escapes entities, so an
// unsanitised sink is stored XSS with session tokens sitting in localStorage.
{
  const SANCTIONED = /sanitizeRichText\(|sanitizeAsciiHtml\(/;
  // chart.tsx builds a <style> block from a developer-authored config object,
  // is unreachable from user input, and is unused dead shadcn code besides.
  const ALLOWED = new Set(['src/components/ui/chart.tsx', 'src/lib/sanitize.ts']);
  for (const f of walk('src', ['.tsx', '.ts'])) {
    if (ALLOWED.has(f)) continue;
    const s = stripJsComments(read(f));
    if (!s.includes('dangerouslySetInnerHTML')) continue;
    for (const line of s.split('\n')) {
      if (line.includes('dangerouslySetInnerHTML') && !SANCTIONED.test(line)) {
        fail('C1 unsanitised HTML sink', `${f}: ${line.trim()}`);
      }
    }
  }
}

// --- CORS: no endpoint may reflect a wildcard origin ------------------------
for (const f of walk('api', ['.ts'])) {
  if (/Access-Control-Allow-Origin['"]\s*,\s*['"]\*/.test(stripJsComments(read(f)))) {
    fail('Wildcard CORS', `${f} — use applyCors from lib/cors.ts`);
  }
}

// --- S4: no third-party key may be VITE_-prefixed ---------------------------
// Anything VITE_ is inlined into the published bundle; that is how the Giphy
// key became extractable. The Supabase pair is public by design (RLS protects
// the data), and the Spotify client id is a public OAuth identifier.
{
  const PUBLIC_OK = /^VITE_(SUPABASE_URL|SUPABASE_ANON_KEY|SHOW_DRAFTS|SPOTIFY_CLIENT_ID)$/;
  for (const f of walk('src', ['.tsx', '.ts'])) {
    for (const m of read(f).matchAll(/import\.meta\.env\.(VITE_[A-Z0-9_]+)/g)) {
      if (!PUBLIC_OK.test(m[1])) {
        fail('S4 secret in client bundle',
          `${f} reads ${m[1]} — VITE_ vars ship to the browser; proxy it through api/`);
      }
    }
  }
}

// --- Deploy: api/ is one Vercel function per file, Hobby allows 12 ----------
{
  const fns = walk('api', ['.ts']);
  if (fns.length > 12) {
    fail('Hobby function cap',
      `api/ has ${fns.length} files, cap is 12 — fold into an existing ?action= endpoint`);
  }
  const helpers = fns.filter((f) => f.startsWith('api/lib/'));
  if (helpers.length) {
    fail('Helper under api/',
      `${helpers.join(', ')} — shared code belongs in lib/ or it spends a function slot`);
  }
  notes.push(`api/ functions: ${fns.length} of 12`);
}

// --- H5: codes and tokens must not come from Math.random() ------------------
for (const f of [...walk('api', ['.ts']), ...walk('lib', ['.ts'])]) {
  const s = stripJsComments(read(f));
  if (/Math\.random\(\)/.test(s) && /\b(otp|token|secret)\b/i.test(s)) {
    fail('H5 weak randomness', `${f} — use crypto.randomInt for codes and tokens`);
  }
}

// --- H6: no secret may have a hard-coded fallback ---------------------------
// The IP salt had one, in a public repo, which made every ip_hash reversible.
for (const f of [...walk('api', ['.ts']), ...walk('lib', ['.ts'])]) {
  const re = /process\.env\.([A-Z0-9_]*(?:SALT|SECRET|API_KEY)[A-Z0-9_]*)\s*\|\|\s*(['"])(.+?)\2/g;
  for (const m of stripJsComments(read(f)).matchAll(re)) {
    fail('H6 hard-coded secret fallback',
      `${f}: ${m[1]} falls back to a literal — fail closed with '' instead`);
  }
}

// --- C3 / 42P13: SQL traps, checked on audited migrations only --------------
// A policy with no TO clause applies to PUBLIC (anon), and service_role
// bypasses RLS so it never needs one. The historical SQL pile is superseded by
// the 2026-11-30 migrations, so only dated files from then on are checked.
{
  const sql = walk('supabase', ['.sql']).filter((f) => {
    const base = f.split('/').pop();
    return /^\d{4}-\d{2}-\d{2}/.test(base) && base >= '2026-11-30';
  });
  for (const f of sql) {
    const s = stripSqlComments(read(f));
    for (const m of s.matchAll(/CREATE POLICY[\s\S]{0,400}?;/g)) {
      const stmt = m[0];
      if (!/USING\s*\(\s*true\s*\)|WITH CHECK\s*\(\s*true\s*\)/i.test(stmt)) continue;
      if (/\bTO\s+(authenticated|anon|service_role|public)\b/i.test(stmt)) continue;
      // Writes only. An unconditional public SELECT is a legitimate pattern
      // here: posts are world-readable, and site_settings MUST be readable by
      // anon because the posts INSERT policy subqueries it.
      const cmd = (stmt.match(/FOR\s+(ALL|SELECT|INSERT|UPDATE|DELETE)/i) || [, 'ALL'])[1].toUpperCase();
      if (cmd === 'SELECT') continue;
      fail('C3 write policy with no TO clause',
        `${f}: unconditional ${cmd} policy without TO applies to PUBLIC\n      ${stmt.split('\n')[0].trim()}`);
    }
    for (const m of s.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\s*\([^)]*\)\s*\r?\nRETURNS TABLE/g)) {
      fail('42P13 risk',
        `${f}: ${m[1]} RETURNS TABLE via CREATE OR REPLACE — DROP FUNCTION IF EXISTS first`);
    }
  }
  notes.push(`audited SQL migrations checked: ${sql.length}`);
}

// --- H8: the security headers must stay, and the CSP must stay strict -------
{
  const v = JSON.parse(read('vercel.json'));
  const all = (v.headers || []).flatMap((h) => h.headers || []);
  const byKey = Object.fromEntries(all.map((h) => [h.key.toLowerCase(), h.value]));
  for (const k of ['content-security-policy', 'strict-transport-security',
                   'x-content-type-options', 'x-frame-options', 'referrer-policy']) {
    if (!byKey[k]) fail('H8 missing security header', `vercel.json has no ${k}`);
  }
  const csp = byKey['content-security-policy'] || '';
  const scriptSrc = (csp.match(/script-src ([^;]*)/) || [])[1] || '';
  if (scriptSrc.includes("'unsafe-inline'")) {
    fail('H8 CSP weakened',
      "script-src regained 'unsafe-inline' — keep inline <script> out of index.html instead");
  }
  if (!/frame-ancestors\s+'none'/.test(csp)) {
    fail('H8 CSP weakened', "CSP lost frame-ancestors 'none'");
  }
}

// --- report ----------------------------------------------------------------
for (const n of notes) console.log(`  · ${n}`);
if (!failures.length) {
  console.log('\n✓ all security invariants hold');
  process.exit(0);
}
console.error(`\n✗ ${failures.length} security invariant${failures.length > 1 ? 's' : ''} violated:\n`);
for (const { check, detail } of failures) console.error(`  [${check}]\n      ${detail}\n`);
console.error('Each check maps to a hole that was live in this repo before 2026-11-30.');
console.error('See .cc-sessions/2026-11-30-security-audit.md and CLAUDE.md.\n');
process.exit(1);
