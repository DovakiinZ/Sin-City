import DOMPurify from 'dompurify';

/**
 * Central HTML sanitisation for anything that reaches dangerouslySetInnerHTML.
 *
 * Post / comment bodies are authored by anyone (anonymous posting is enabled)
 * and are stored verbatim, then passed through decodeHtml() before render —
 * which un-escapes entities. Without a sanitiser that path turns any stored
 * `&lt;img onerror=...&gt;` into executing script in every reader's browser,
 * and the Supabase session lives in localStorage. Everything that renders
 * stored HTML MUST go through one of the helpers below.
 */

// Tags TipTap's starter-kit + our link/image extensions can legitimately emit.
const RICH_TEXT_TAGS = [
    'p', 'br', 'div', 'span',
    'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'del', 'mark', 'sub', 'sup',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'ul', 'ol', 'li',
    'blockquote', 'pre', 'code', 'hr',
    'a', 'img',
    'table', 'thead', 'tbody', 'tr', 'th', 'td',
];

const RICH_TEXT_ATTRS = [
    'href', 'title', 'target', 'rel',
    'src', 'alt', 'width', 'height', 'loading',
    'class', 'dir', 'colspan', 'rowspan',
    // `style` is allowed but DOMPurify still parses and filters its contents,
    // so url()/expression() payloads are dropped.
    'style',
];

let hooksInstalled = false;

function installHooks() {
    if (hooksInstalled) return;
    hooksInstalled = true;

    // Any link that survives sanitisation must be inert against tab-nabbing.
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
        if (node.nodeName === 'A' && node.hasAttribute('href')) {
            node.setAttribute('target', '_blank');
            node.setAttribute('rel', 'noopener noreferrer nofollow ugc');
        }
    });
}

/**
 * Sanitise a post/comment body for rendering. Keeps formatting and links,
 * drops scripts, event handlers, iframes, forms and javascript:/data: URLs.
 */
export function sanitizeRichText(html: string | null | undefined): string {
    if (!html) return '';
    installHooks();
    return DOMPurify.sanitize(html, {
        ALLOWED_TAGS: RICH_TEXT_TAGS,
        ALLOWED_ATTR: RICH_TEXT_ATTRS,
        // http/https/mailto/relative only — blocks javascript: and data: hrefs.
        ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
        FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'link', 'meta', 'base', 'svg', 'math'],
        FORBID_ATTR: ['srcdoc', 'formaction', 'xlink:href', 'ping'],
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false,
        USE_PROFILES: { html: true },
    });
}

/**
 * Sanitise locally generated ASCII-art markup (<pre>/<span>/<br> only).
 * Defence in depth: this HTML is built client-side, but it is still fed to
 * dangerouslySetInnerHTML so it goes through a sanitiser like everything else.
 */
export function sanitizeAsciiHtml(html: string | null | undefined): string {
    if (!html) return '';
    return DOMPurify.sanitize(html, {
        ALLOWED_TAGS: ['pre', 'span', 'br', 'div'],
        ALLOWED_ATTR: ['style', 'class'],
        ALLOW_DATA_ATTR: false,
    });
}
