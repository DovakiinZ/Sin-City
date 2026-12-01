import type {
  EngineEvent, EngineProgressPayload, EngineStatePayload, PlayerEngine, PlayerTrack,
} from './types';
import { spotifyUri } from './resolve';

const API_SRC = 'https://open.spotify.com/embed/iframe-api/v1';
let apiPromise: Promise<any> | null = null;

function loadApi(): Promise<any> {
  if (apiPromise) return apiPromise;
  apiPromise = new Promise<any>((resolve, reject) => {
    const w = window as unknown as Record<string, any>;
    w.onSpotifyIframeApiReady = (IFrameAPI: any) => resolve(IFrameAPI);
    const script = document.createElement('script');
    script.src = API_SRC;
    script.async = true;
    script.onerror = () => reject(new Error('Spotify Embed API failed to load'));
    document.head.appendChild(script);
  });
  return apiPromise;
}

/**
 * Spotify reports position/duration in milliseconds. Anything above this
 * threshold is therefore ms, not seconds — a track longer than ~2.8 hours
 * would be misread, which no row in music_links is.
 */
const MS_THRESHOLD = 10_000;
const toSeconds = (n: number): number =>
  !Number.isFinite(n) || n <= 0 ? 0 : n > MS_THRESHOLD ? n / 1000 : n;

export function createSpotifyEngine(): PlayerEngine {
  const listeners = new Map<EngineEvent, Set<(p?: unknown) => void>>();
  let controller: any = null;
  let destroyed = false;
  let sawFirstUpdate = false;

  const emit = (evt: EngineEvent, payload?: unknown) => {
    listeners.get(evt)?.forEach((cb) => cb(payload));
  };

  return {
    id: 'spotify',
    // Spotify's documented controller methods include no volume control.
    supportsVolume: false,

    async mount(container: HTMLElement) {
      const IFrameAPI = await loadApi();
      if (destroyed) return;
      await new Promise<void>((resolve) => {
        IFrameAPI.createController(
          container,
          { width: '100%', height: '80' },
          (ctrl: any) => {
            controller = ctrl;
            ctrl.addListener?.('ready', () => emit('ready'));
            ctrl.addListener?.('playback_update', (e: any) => {
              const d = e?.data ?? {};
              const position = toSeconds(Number(d.position));
              const duration = toSeconds(Number(d.duration));
              emit('progress', { position, duration } as EngineProgressPayload);
              if (typeof d.isPaused === 'boolean') {
                emit('state', { playing: !d.isPaused } as EngineStatePayload);
              }
              // Spotify has no distinct 'ended' event; detect the boundary.
              if (duration > 0 && position >= duration - 0.4 && sawFirstUpdate) {
                emit('ended');
              }
              sawFirstUpdate = true;
            });
            resolve();
          },
        );
      });
    },

    async load(track: PlayerTrack, autoplay: boolean) {
      const uri = spotifyUri(track.url);
      if (!uri) {
        emit('error', 'unresolvable');
        return;
      }
      if (!controller) return;
      sawFirstUpdate = false;
      controller.loadUri(uri);
      if (autoplay) {
        // loadUri does not autoplay; resume() after the embed swaps entity.
        setTimeout(() => controller?.resume?.(), 400);
      }
    },

    play() { controller?.resume?.(); },
    pause() { controller?.pause?.(); },
    seek(seconds: number) { controller?.seek?.(seconds); },

    // Declared unsupported; kept as a no-op so the interface stays uniform.
    setVolume() { /* see supportsVolume */ },

    destroy() {
      destroyed = true;
      listeners.clear();
      try { controller?.destroy?.(); } catch { /* already gone */ }
      controller = null;
    },

    on(evt: EngineEvent, cb: (p?: unknown) => void) {
      if (!listeners.has(evt)) listeners.set(evt, new Set());
      listeners.get(evt)!.add(cb);
      return () => listeners.get(evt)?.delete(cb);
    },
  };
}
