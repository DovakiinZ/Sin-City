// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { sanitizeRichText, sanitizeAsciiHtml } from '../src/lib/sanitize';
import { decodeHtml } from '../src/lib/markdown';

/**
 * Post bodies are authored by anyone (anonymous posting is on) and are rendered
 * with dangerouslySetInnerHTML after decodeHtml(), which un-escapes entities.
 * These cases are the payloads that used to execute in every reader's browser.
 */
describe('sanitizeRichText — stored XSS payloads', () => {
  it('drops script tags', () => {
    const out = sanitizeRichText('<p>hi</p><script>alert(1)</script>');
    expect(out).not.toContain('<script');
    expect(out).not.toContain('alert(1)');
    expect(out).toContain('<p>hi</p>');
  });

  it('drops inline event handlers', () => {
    const out = sanitizeRichText('<img src=x onerror="fetch(\'//evil\')">');
    expect(out).not.toContain('onerror');
  });

  it('drops javascript: hrefs but keeps the link text', () => {
    const out = sanitizeRichText('<a href="javascript:alert(1)">click</a>');
    expect(out).not.toContain('javascript:');
    expect(out).toContain('click');
  });

  it('drops iframes, objects and forms', () => {
    const out = sanitizeRichText(
      '<iframe src="//evil"></iframe><object data="x"></object><form action="//evil"><input name="p"></form>',
    );
    expect(out).not.toMatch(/<(iframe|object|form|input)/);
  });

  it('drops svg-based payloads', () => {
    const out = sanitizeRichText('<svg><animate onbegin="alert(1)" attributeName="x"/></svg>');
    expect(out).not.toContain('onbegin');
    expect(out).not.toContain('<svg');
  });

  it('survives the entity-escaped shape that decodeHtml un-escapes', () => {
    // This is the exact stored form that reached the DOM before the fix.
    const stored = '&lt;img src=x onerror=alert(1)&gt;';
    const out = sanitizeRichText(decodeHtml(stored));
    expect(out).not.toContain('onerror');
  });

  it('keeps legitimate formatting and links', () => {
    const out = sanitizeRichText(
      '<p><strong>bold</strong> <em>italic</em></p><ul><li>one</li></ul><a href="https://example.com">link</a>',
    );
    expect(out).toContain('<strong>bold</strong>');
    expect(out).toContain('<em>italic</em>');
    expect(out).toContain('<li>one</li>');
    expect(out).toContain('href="https://example.com"');
  });

  it('makes surviving links inert against tab-nabbing', () => {
    const out = sanitizeRichText('<a href="https://example.com">x</a>');
    expect(out).toContain('rel="noopener noreferrer nofollow ugc"');
    expect(out).toContain('target="_blank"');
  });

  it('handles empty and nullish input', () => {
    expect(sanitizeRichText('')).toBe('');
    expect(sanitizeRichText(null)).toBe('');
    expect(sanitizeRichText(undefined)).toBe('');
  });
});

describe('sanitizeAsciiHtml', () => {
  it('keeps the pre/span markup the converter emits', () => {
    const art = '<pre style="color:white"><span style="color:rgb(1,2,3)">#</span><br></pre>';
    const out = sanitizeAsciiHtml(art);
    expect(out).toContain('<pre');
    expect(out).toContain('<span');
  });

  it('still strips script content', () => {
    const out = sanitizeAsciiHtml('<pre>ok</pre><script>alert(1)</script>');
    expect(out).not.toContain('<script');
  });
});
