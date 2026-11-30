/**
 * Hosts whose URLs the app is willing to navigate to or embed.
 *
 * music_links.url and post music_metadata.embed_url are stored values that end
 * up in window.location.href, window.open and an iframe src. A stored
 * `javascript:` URL in any of those executes in the app origin, where the
 * Supabase session lives — so the scheme and host are checked at every sink,
 * not just where the value was entered.
 */
const ALLOWED_MUSIC_HOSTS = [
    'open.spotify.com',
    'music.youtube.com',
    'youtube.com',
    'www.youtube.com',
    'youtu.be',
    'music.apple.com',
    'embed.music.apple.com',
    'www.youtube-nocookie.com',
];

export function isSafeMusicUrl(raw: unknown): boolean {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return false;
    try {
        const u = new URL(raw);
        if (u.protocol !== 'https:') return false;
        return ALLOWED_MUSIC_HOSTS.includes(u.hostname.toLowerCase());
    } catch {
        return false;
    }
}
