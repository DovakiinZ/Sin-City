import type {
  EngineEvent, EngineStatePayload, PlayerEngine, PlayerTrack,
} from './types';
import { spotifyUri } from './resolve';
import { isTrackEnded, normaliseProgress, type TimeUnit } from './progress';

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
 * Spotify reports position and duration in milliseconds. This is declared once
 * for the engine rather than sniffed per value: sniffing gave the two fields of
 * a single payload different scales, which fired a false end-of-track on every
 * song. See tests/player-progress.test.ts.
 */
const UNIT: TimeUnit = 'ms';

export function createSpotifyEngine(): PlayerEngine {
  const listeners = new Map<EngineEvent, Set<(p?: unknown) => void>>();
  let controller: any = null;
  let destroyed = false;
  /** Reset on each load, so 'ended' fires at most once per track. */
  let endedEmitted = false;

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
              const progress = normaliseProgress(d.position, d.duration, UNIT);
              emit('progress', progress);
              if (typeof d.isPaused === 'boolean') {
                emit('state', { playing: !d.isPaused } as EngineStatePayload);
              }
              // Spotify has no distinct 'ended' event, so the boundary is
              // detected from progress. endedEmitted makes it fire at most once
              // per track: repeated updates at the end would otherwise advance
              // the queue several times.
              if (!endedEmitted && isTrackEnded(progress.position, progress.duration)) {
                endedEmitted = true;
                emit('ended');
              }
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
      endedEmitted = false;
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
