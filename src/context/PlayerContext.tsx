import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react';
import type { EngineId, PlayerEngine, PlayerTrack } from '@/lib/player/types';
import { resolveEngine } from '@/lib/player/resolve';
import {
  currentTrack, loadQueue as buildQueue, markUnplayable,
  nextIndex, playableCount, prevIndex, type QueueState,
} from '@/lib/player/queue';
import { createYouTubeEngine } from '@/lib/player/youtubeEngine';
import { createSpotifyEngine } from '@/lib/player/spotifyEngine';

type Status = 'idle' | 'loading' | 'playing' | 'paused';

interface PlayerValue {
  tracks: PlayerTrack[];
  index: number;
  current: PlayerTrack | null;
  status: Status;
  engineId: EngineId | null;
  position: number;
  duration: number;
  volume: number;
  supportsVolume: boolean;
  drawerOpen: boolean;
  videoLocked: boolean;
  playableCount: number;
  loadQueue: (tracks: PlayerTrack[], startIndex?: number, autoplay?: boolean) => void;
  playTrack: (index: number) => void;
  toggle: () => void;
  next: () => void;
  prev: () => void;
  stop: () => void;
  seek: (seconds: number) => void;
  setVolume: (pct: number) => void;
  setDrawerOpen: (open: boolean) => void;
  registerContainer: (id: EngineId, el: HTMLElement | null) => void;
}

const PlayerContext = createContext<PlayerValue | null>(null);

export function usePlayer(): PlayerValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used inside PlayerProvider');
  return ctx;
}

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const [queue, setQueue] = useState<QueueState>({ tracks: [], index: -1, unplayable: [] });
  const [status, setStatus] = useState<Status>('idle');
  const [engineId, setEngineId] = useState<EngineId | null>(null);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(70);
  const [supportsVolume, setSupportsVolume] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const containers = useRef<Partial<Record<EngineId, HTMLElement>>>({});
  const engines = useRef<Partial<Record<EngineId, PlayerEngine>>>({});
  const mounting = useRef<Partial<Record<EngineId, Promise<void>>>>({});

  const queueRef = useRef(queue);
  queueRef.current = queue;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;

  /**
   * getEngine needs advance, activate needs getEngine, and advance needs
   * activate. The ref breaks that cycle without relying on declaration order.
   */
  const advanceRef = useRef<(dir: 1 | -1) => void>(() => undefined);

  const registerContainer = useCallback((id: EngineId, el: HTMLElement | null) => {
    if (el) containers.current[id] = el;
    else delete containers.current[id];
  }, []);

  /** Creates and mounts an engine on first use, once. */
  const getEngine = useCallback(async (id: EngineId): Promise<PlayerEngine | null> => {
    if (engines.current[id]) {
      await mounting.current[id];
      return engines.current[id] ?? null;
    }
    const container = containers.current[id];
    if (!container) {
      console.warn(`[player] no container registered for ${id}`);
      return null;
    }

    const engine = id === 'youtube' ? createYouTubeEngine() : createSpotifyEngine();
    engines.current[id] = engine;

    engine.on('state', (p) => {
      const playing = (p as { playing: boolean } | undefined)?.playing;
      setStatus(playing ? 'playing' : 'paused');
    });
    engine.on('progress', (p) => {
      const prog = p as { position: number; duration: number } | undefined;
      if (!prog) return;
      setPosition(prog.position);
      if (prog.duration > 0) setDuration(prog.duration);
    });
    engine.on('ended', () => advanceRef.current(1));
    engine.on('error', () => {
      const track = currentTrack(queueRef.current);
      if (!track) return;
      console.warn(`[player] engine refused "${track.title}" — skipping`);
      const marked = markUnplayable(queueRef.current, track.id);
      setQueue(marked);
      queueRef.current = marked;
      advanceRef.current(1);
    });

    const p = engine.mount(container).catch((err) => {
      console.warn('[player] engine failed to mount', err);
      delete engines.current[id];
    });
    mounting.current[id] = p;
    await p;
    const mounted = engines.current[id];
    mounted?.setVolume(volumeRef.current);
    return mounted ?? null;
  }, []);

  /** Loads an index, pausing whichever engine is not needed. */
  const activate = useCallback(async (index: number, autoplay: boolean) => {
    const state = queueRef.current;
    const track = state.tracks[index];
    if (!track) {
      setStatus('idle');
      return;
    }
    const id = resolveEngine(track.url);
    if (!id) {
      console.warn(`[player] unplayable url on "${track.title}" — skipping`);
      const marked = markUnplayable(state, track.id);
      setQueue(marked);
      queueRef.current = marked;
      const nxt = nextIndex(marked);
      if (nxt !== -1 && nxt !== index) {
        const updated = { ...marked, index: nxt };
        setQueue(updated);
        queueRef.current = updated;
        void activate(nxt, autoplay);
      } else {
        setStatus('idle');
      }
      return;
    }

    // Only one engine sounds at a time.
    (Object.keys(engines.current) as EngineId[]).forEach((other) => {
      if (other !== id) engines.current[other]?.pause();
    });

    setStatus('loading');
    setPosition(0);
    setDuration(0);
    setEngineId(id);
    // The YouTube frame has to be on screen while it plays.
    if (id === 'youtube' && autoplay) setDrawerOpen(true);

    const engine = await getEngine(id);
    if (!engine) {
      setStatus('idle');
      return;
    }
    setSupportsVolume(engine.supportsVolume);
    await engine.load(track, autoplay);
    if (!autoplay) setStatus('paused');
  }, [getEngine]);

  const advance = useCallback((dir: 1 | -1) => {
    const state = queueRef.current;
    const i = dir === 1 ? nextIndex(state) : prevIndex(state);
    if (i === -1) {
      setStatus('idle');
      return;
    }
    const updated = { ...state, index: i };
    setQueue(updated);
    queueRef.current = updated;
    void activate(i, true);
  }, [activate]);

  useEffect(() => {
    advanceRef.current = advance;
  }, [advance]);

  const loadQueue = useCallback(
    (tracks: PlayerTrack[], startIndex = 0, autoplay = true) => {
      const next = buildQueue(tracks, startIndex);
      setQueue(next);
      queueRef.current = next;
      if (next.index === -1) {
        setStatus('idle');
        return;
      }
      void activate(next.index, autoplay);
    },
    [activate],
  );

  const playTrack = useCallback((index: number) => {
    const state = queueRef.current;
    if (index < 0 || index >= state.tracks.length) return;
    const updated = { ...state, index };
    setQueue(updated);
    queueRef.current = updated;
    void activate(index, true);
  }, [activate]);

  const toggle = useCallback(() => {
    const engine = engineId ? engines.current[engineId] : null;
    if (!engine) {
      if (queueRef.current.index >= 0) void activate(queueRef.current.index, true);
      return;
    }
    if (status === 'playing') engine.pause();
    else engine.play();
  }, [engineId, status, activate]);

  const stop = useCallback(() => {
    (Object.values(engines.current) as PlayerEngine[]).forEach((e) => {
      e?.pause();
      e?.seek(0);
    });
    setStatus('paused');
    setPosition(0);
  }, []);

  const seek = useCallback((seconds: number) => {
    if (!engineId) return;
    engines.current[engineId]?.seek(seconds);
    setPosition(seconds);
  }, [engineId]);

  const setVolume = useCallback((pct: number) => {
    setVolumeState(pct);
    (Object.values(engines.current) as PlayerEngine[]).forEach((e) => e?.setVolume(pct));
  }, []);

  // Tear every engine down when the app unmounts.
  useEffect(() => () => {
    (Object.values(engines.current) as PlayerEngine[]).forEach((e) => e?.destroy());
    engines.current = {};
  }, []);

  const value = useMemo<PlayerValue>(() => ({
    tracks: queue.tracks,
    index: queue.index,
    current: currentTrack(queue),
    status,
    engineId,
    position,
    duration,
    volume,
    supportsVolume,
    drawerOpen,
    videoLocked: engineId === 'youtube' && status === 'playing',
    playableCount: playableCount(queue),
    loadQueue,
    playTrack,
    toggle,
    next: () => advance(1),
    prev: () => advance(-1),
    stop,
    seek,
    setVolume,
    setDrawerOpen,
    registerContainer,
  }), [
    queue, status, engineId, position, duration, volume, supportsVolume, drawerOpen,
    loadQueue, playTrack, toggle, advance, stop, seek, setVolume, registerContainer,
  ]);

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}
