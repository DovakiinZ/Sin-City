import { isSafeMusicUrl } from '../safeUrl';
import { extractYouTubeVideoId } from '../../utils/youtube';
import type { EngineId } from './types';

const YOUTUBE_HOSTS = [
  'music.youtube.com',
  'youtube.com',
  'www.youtube.com',
  'youtu.be',
  'www.youtube-nocookie.com',
];

const SPOTIFY_HOST = 'open.spotify.com';

/** Entity types the Spotify Embed player accepts. */
const SPOTIFY_TYPES = ['track', 'album', 'playlist', 'artist', 'episode', 'show'];

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Builds a spotify: URI from a web URL.
 *
 * The id length is checked loosely (base62, 10-40 chars) rather than pinned to
 * 22: being strict would silently turn a valid row unplayable, while the loose
 * bound still rejects junk, empty segments and traversal attempts.
 */
export function spotifyUri(url: string): string | null {
  if (!isSafeMusicUrl(url)) return null;
  if (hostOf(url) !== SPOTIFY_HOST) return null;

  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }

  const parts = pathname.split('/').filter(Boolean);
  const typeIdx = parts.findIndex((p) => SPOTIFY_TYPES.includes(p.toLowerCase()));
  if (typeIdx === -1) return null;

  const type = parts[typeIdx].toLowerCase();
  const id = parts[typeIdx + 1];
  if (!id || !/^[A-Za-z0-9]{10,40}$/.test(id)) return null;

  return `spotify:${type}:${id}`;
}

/** Host-checked wrapper around the existing extractor. */
export function youTubeVideoId(url: string): string | null {
  if (!isSafeMusicUrl(url)) return null;
  const host = hostOf(url);
  if (!host || !YOUTUBE_HOSTS.includes(host)) return null;
  return extractYouTubeVideoId(url);
}

/**
 * The single entry point from stored data into playback. Returns null for
 * anything that must not be loaded — including Apple Music, which safeUrl
 * allowlists for post embeds but which has no adapter here.
 */
export function resolveEngine(url: unknown): EngineId | null {
  if (!isSafeMusicUrl(url)) return null;
  const raw = url as string;
  const host = hostOf(raw);
  if (!host) return null;
  if (host === SPOTIFY_HOST) return spotifyUri(raw) ? 'spotify' : null;
  if (YOUTUBE_HOSTS.includes(host)) return youTubeVideoId(raw) ? 'youtube' : null;
  return null;
}
