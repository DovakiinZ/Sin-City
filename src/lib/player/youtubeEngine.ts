import type {
  EngineEvent, EngineProgressPayload, EngineStatePayload, PlayerEngine, PlayerTrack,
} from './types';
import { youTubeVideoId } from './resolve';

const API_SRC = 'https://www.youtube.com/iframe_api';
let apiPromise: Promise<void> | null = null;

/** Loads the IFrame API once per page, chaining any pre-existing callback. */
function loadApi(): Promise<void> {
  if (apiPromise) return apiPromise;
  apiPromise = new Promise<void>((resolve, reject) => {
    const w = window as unknown as Record<string, any>;
    if (w.YT?.Player) {
      resolve();
      return;
    }
    const previous = w.onYouTubeIframeAPIReady;
    w.onYouTubeIframeAPIReady = () => {
      if (typeof previous === 'function') previous();
      resolve();
    };
    const script = document.createElement('script');
    script.src = API_SRC;
    script.async = true;
    script.onerror = () => reject(new Error('YouTube IFrame API failed to load'));
    document.head.appendChild(script);
  });
  return apiPromise;
}

export function createYouTubeEngine(): PlayerEngine {
  const listeners = new Map<EngineEvent, Set<(p?: unknown) => void>>();
  let player: any = null;
  let poll: ReturnType<typeof setInterval> | null = null;
  let destroyed = false;
  let pendingVolume = 70;
  /**
   * Reset on each load. The IFrame API can report one refused video twice,
   * and the provider blames whichever track is current — so a repeat would
   * skip, and blacklist, the next song as well.
   */
  let errorEmitted = false;

  const emit = (evt: EngineEvent, payload?: unknown) => {
    listeners.get(evt)?.forEach((cb) => cb(payload));
  };

  const stopPoll = () => {
    if (poll) {
      clearInterval(poll);
      poll = null;
    }
  };

  const startPoll = () => {
    if (poll) return;
    poll = setInterval(() => {
      if (!player?.getCurrentTime) return;
      emit('progress', {
        position: player.getCurrentTime() || 0,
        duration: player.getDuration() || 0,
      } as EngineProgressPayload);
    }, 250);
  };

  return {
    id: 'youtube',
    supportsVolume: true,

    async mount(container: HTMLElement) {
      await loadApi();
      if (destroyed) return;
      const w = window as unknown as Record<string, any>;
      await new Promise<void>((resolve) => {
        player = new w.YT.Player(container, {
          host: 'https://www.youtube-nocookie.com',
          playerVars: {
            controls: 0, modestbranding: 1, rel: 0,
            disablekb: 1, playsinline: 1, iv_load_policy: 3,
          },
          events: {
            onReady: () => {
              player.setVolume(pendingVolume);
              emit('ready');
              resolve();
            },
            onStateChange: (e: any) => {
              const YT = w.YT.PlayerState;
              if (e.data === YT.PLAYING) {
                emit('state', { playing: true } as EngineStatePayload);
                startPoll();
              } else if (e.data === YT.PAUSED) {
                emit('state', { playing: false } as EngineStatePayload);
                stopPoll();
              } else if (e.data === YT.ENDED) {
                emit('state', { playing: false } as EngineStatePayload);
                stopPoll();
                emit('ended');
              }
            },
            // The commonest real failure: embedding is refused at play time.
            onError: (e: any) => {
              if (errorEmitted) return;
              errorEmitted = true;
              emit('error', e?.data ?? 'unknown');
            },
          },
        });
      });
    },

    async load(track: PlayerTrack, autoplay: boolean) {
      const id = youTubeVideoId(track.url);
      if (!id) {
        emit('error', 'unresolvable');
        return;
      }
      if (!player) return;
      errorEmitted = false;
      if (autoplay) player.loadVideoById(id);
      else player.cueVideoById(id);
    },

    play() { player?.playVideo?.(); },
    pause() { player?.pauseVideo?.(); },
    seek(seconds: number) { player?.seekTo?.(seconds, true); },

    setVolume(pct: number) {
      pendingVolume = pct;
      player?.setVolume?.(pct);
    },

    destroy() {
      destroyed = true;
      stopPoll();
      listeners.clear();
      try { player?.destroy?.(); } catch { /* already gone */ }
      player = null;
    },

    on(evt: EngineEvent, cb: (p?: unknown) => void) {
      if (!listeners.has(evt)) listeners.set(evt, new Set());
      listeners.get(evt)!.add(cb);
      return () => listeners.get(evt)?.delete(cb);
    },
  };
}
