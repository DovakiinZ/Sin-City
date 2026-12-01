import { describe, it, expect } from 'vitest';
import {
  resolveEngine, sameSpotifyEntity, spotifyUri, youTubeVideoId,
} from '../src/lib/player/resolve';

/**
 * music_links.url is a stored value that, before 2026-11-30g, any logged-in
 * account could write. It now ends up in an SDK load call instead of
 * location.href, so resolveEngine is the one place that decides whether a
 * stored string is safe to act on at all.
 */
describe('resolveEngine — the seed catalogue', () => {
  it('routes Spotify track links to the spotify engine', () => {
    expect(resolveEngine('https://open.spotify.com/track/3n3Ppam7vgaVa1iaRUc9Lp')).toBe('spotify');
  });

  it('routes music.youtube.com watch links to the youtube engine', () => {
    expect(resolveEngine('https://music.youtube.com/watch?v=fJ9rUzIMcZQ')).toBe('youtube');
  });

  it('routes youtu.be short links to the youtube engine', () => {
    expect(resolveEngine('https://youtu.be/fJ9rUzIMcZQ')).toBe('youtube');
  });

  it('routes www.youtube.com watch links to the youtube engine', () => {
    expect(resolveEngine('https://www.youtube.com/watch?v=kJQP7kiw5Fk')).toBe('youtube');
  });

  it('handles Spotify intl- path prefixes', () => {
    expect(resolveEngine('https://open.spotify.com/intl-pt/track/0VjIjW4GlUZAMYd2vXMi3b')).toBe('spotify');
  });
});

describe('resolveEngine — refusals', () => {
  it('refuses javascript: URLs', () => {
    expect(resolveEngine('javascript:alert(1)')).toBeNull();
  });

  it('refuses http:// even on an allowlisted host', () => {
    expect(resolveEngine('http://open.spotify.com/track/3n3Ppam7vgaVa1iaRUc9Lp')).toBeNull();
  });

  it('refuses host-confusion suffixes', () => {
    expect(resolveEngine('https://open.spotify.com.evil.tld/track/3n3Ppam7vgaVa1iaRUc9Lp')).toBeNull();
  });

  it('refuses a non-allowlisted host', () => {
    expect(resolveEngine('https://evil.tld/track/3n3Ppam7vgaVa1iaRUc9Lp')).toBeNull();
  });

  it('refuses Apple Music — allowlisted for embeds but no SDK adapter exists', () => {
    expect(resolveEngine('https://music.apple.com/us/album/x/123')).toBeNull();
  });

  it('refuses an allowlisted host with no extractable id', () => {
    expect(resolveEngine('https://open.spotify.com/')).toBeNull();
    expect(resolveEngine('https://www.youtube.com/feed/trending')).toBeNull();
  });

  it('refuses non-strings and empty input', () => {
    expect(resolveEngine(null)).toBeNull();
    expect(resolveEngine(undefined)).toBeNull();
    expect(resolveEngine(42)).toBeNull();
    expect(resolveEngine('')).toBeNull();
  });
});

describe('spotifyUri', () => {
  it('builds a track URI', () => {
    expect(spotifyUri('https://open.spotify.com/track/3n3Ppam7vgaVa1iaRUc9Lp'))
      .toBe('spotify:track:3n3Ppam7vgaVa1iaRUc9Lp');
  });

  it('builds an album URI and ignores query strings', () => {
    expect(spotifyUri('https://open.spotify.com/album/1DFixLWuPkv3KT3TnV35m3?si=abc'))
      .toBe('spotify:album:1DFixLWuPkv3KT3TnV35m3');
  });

  it('survives an intl- prefix', () => {
    expect(spotifyUri('https://open.spotify.com/intl-de/track/0VjIjW4GlUZAMYd2vXMi3b'))
      .toBe('spotify:track:0VjIjW4GlUZAMYd2vXMi3b');
  });

  it('rejects an unknown entity type', () => {
    expect(spotifyUri('https://open.spotify.com/user/someone')).toBeNull();
  });

  it('rejects a path-traversal id', () => {
    expect(spotifyUri('https://open.spotify.com/track/..%2F..%2Fetc')).toBeNull();
  });

  it('rejects a non-Spotify host', () => {
    expect(spotifyUri('https://music.youtube.com/watch?v=fJ9rUzIMcZQ')).toBeNull();
  });
});

/**
 * The Spotify embed does not autoplay, and loadUri resolves before the entity
 * has swapped. The engine therefore waits for a playback_update whose
 * playingURI matches what it asked for, rather than guessing a delay — the
 * first implementation used setTimeout(400) and tracks silently failed to
 * start.
 */
describe('sameSpotifyEntity', () => {
  it('matches two identical URIs', () => {
    expect(sameSpotifyEntity('spotify:track:3n3Ppam7vgaVa1iaRUc9Lp',
                             'spotify:track:3n3Ppam7vgaVa1iaRUc9Lp')).toBe(true);
  });

  it('matches a URI against the equivalent web URL', () => {
    expect(sameSpotifyEntity('spotify:track:3n3Ppam7vgaVa1iaRUc9Lp',
                             'https://open.spotify.com/track/3n3Ppam7vgaVa1iaRUc9Lp')).toBe(true);
  });

  it('matches through an intl- prefix', () => {
    expect(sameSpotifyEntity('spotify:track:0VjIjW4GlUZAMYd2vXMi3b',
                             'https://open.spotify.com/intl-de/track/0VjIjW4GlUZAMYd2vXMi3b')).toBe(true);
  });

  it('does not match different ids', () => {
    expect(sameSpotifyEntity('spotify:track:3n3Ppam7vgaVa1iaRUc9Lp',
                             'spotify:track:0VjIjW4GlUZAMYd2vXMi3b')).toBe(false);
  });

  it('does not match the same id under a different entity type', () => {
    expect(sameSpotifyEntity('spotify:track:3n3Ppam7vgaVa1iaRUc9Lp',
                             'spotify:album:3n3Ppam7vgaVa1iaRUc9Lp')).toBe(false);
  });

  it('does not match junk or absent values', () => {
    expect(sameSpotifyEntity(null, null)).toBe(false);
    expect(sameSpotifyEntity(undefined, 'spotify:track:3n3Ppam7vgaVa1iaRUc9Lp')).toBe(false);
    expect(sameSpotifyEntity('', '')).toBe(false);
    expect(sameSpotifyEntity('spotify:track:3n3Ppam7vgaVa1iaRUc9Lp', 42)).toBe(false);
  });
});

describe('youTubeVideoId', () => {
  it('reads the v parameter', () => {
    expect(youTubeVideoId('https://music.youtube.com/watch?v=fJ9rUzIMcZQ')).toBe('fJ9rUzIMcZQ');
  });

  it('reads a youtu.be path', () => {
    expect(youTubeVideoId('https://youtu.be/kJQP7kiw5Fk')).toBe('kJQP7kiw5Fk');
  });

  it('rejects a disallowed host even if it looks like a watch URL', () => {
    expect(youTubeVideoId('https://evil.tld/watch?v=fJ9rUzIMcZQ')).toBeNull();
  });
});
