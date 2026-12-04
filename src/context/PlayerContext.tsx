import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react';
import type { EngineId, PlayerEngine, PlayerTrack } from '@/lib/player/types';
import { resolveEngine } from '@/lib/player/resolve';
import {
  advanceRadio, currentTrack, loadQueue as buildQueue, markUnplayable,
  playableCount, prevIndex, setRadio as applyRadio, topUp, type QueueState,
} from '@/lib/player/queue';
import { rememberRadio, storedRadio } from '@/lib/player/preference';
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
  /** Silenced without losing the chosen volume level. */
  muted: boolean;
  supportsVolume: boolean;
  drawerOpen: boolean;
  playableCount: number;
  /** Endless playback: reaching the end of the queue appends more. */
  radio: boolean;
  /** False when there is no catalogue to reseed from, so the UI can say why. */
  canRadio: boolean;
  loadQueue: (
    tracks: PlayerTrack[],
    startIndex?: number,
    autoplay?: boolean,
    opts?: { radio?: boolean; catalogue?: PlayerTrack[] },
  ) => void;
  playTrack: (index: number) => void;
  toggle: () => void;
  next: () => void;
  prev: () => void;
  stop: () => void;
  seek: (seconds: number) => void;
  setVolume: (pct: number) => void;
  toggleMute: () => void;
  setRadio: (on: boolean) => void;
  setDrawerOpen: (open: boolean) => void;
  registerContainer: (id: EngineId, el: HTMLElement | null) => void;
}

const PlayerContext = createContext<PlayerValue | null>(null);

/**
 * How long to wait for an engine to confirm it started before giving up on
 * autoplay and showing a pressable PLAY instead.
 *
 * Mobile browsers refuse programmatic playback that is not inside a user
 * gesture, and our load() runs after awaiting the SDK's script and ready
 * event — by then the gesture is long gone, so on mobile the engine often
 * never starts and never reports a state. Without this the dock sits on
 * 'loading' forever and PLAY stays dead, which reads as "the dock is broken".
 */
const AUTOPLAY_GRACE_MS = 3000;


export function usePlayer(): PlayerValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used inside PlayerProvider');
  return ctx;
}

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const [queue, setQueue] = useState<QueueState>({
    tracks: [], index: -1, unplayable: [], radio: false, catalogue: [], bag: [],
  });
  const [status, setStatus] = useState<Status>('idle');
  const [engineId, setEngineId] = useState<EngineId | null>(null);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(70);
  const [muted, setMuted] = useState(false);
  const [supportsVolume, setSupportsVolume] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);

  /** Cleared by any engine state or progress event; see AUTOPLAY_GRACE_MS. */
  const watchdog = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearWatchdog = useCallback(() => {
    if (watchdog.current) {
      clearTimeout(watchdog.current);
      watchdog.current = null;
    }
  }, []);

  const containers = useRef<Partial<Record<EngineId, HTMLElement>>>({});
  const engines = useRef<Partial<Record<EngineId, PlayerEngine>>>({});
  const mounting = useRef<Partial<Record<EngineId, Promise<void>>>>({});

  const queueRef = useRef(queue);
  queueRef.current = queue;

  /**
   * Every queue mutation goes through here. The ref has to move in the same
   * tick as the state, because activate() and the engine event handlers read
   * queueRef synchronously and would otherwise act on the previous queue.
   */
  const commit = useCallback((next: QueueState) => {
    setQueue(next);
    queueRef.current = next;
    return next;
  }, []);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  /**
   * Mute is volume 0, not a separate engine capability: neither SDK exposes a
   * mute method, and keeping the chosen level in `volume` is what lets unmute
   * restore it rather than jumping back to a default.
   */
  const effectiveVolume = () => (mutedRef.current ? 0 : volumeRef.current);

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
      clearWatchdog();
      const playing = (p as { playing: boolean } | undefined)?.playing;
      setStatus(playing ? 'playing' : 'paused');
    });
    engine.on('progress', (p) => {
      const prog = p as { position: number; duration: number } | undefined;
      if (!prog) return;
      clearWatchdog();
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
    // An engine mounted while muted must come up silent, not at full volume.
    mounted?.setVolume(effectiveVolume());
    return mounted ?? null;
  }, [clearWatchdog]);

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
      commit(marked);
      // advanceRadio, not nextIndex: with radio on, a queue whose remaining
      // tracks are all refused must still be topped up rather than stopping.
      const { state: grown, index: nxt } = advanceRadio(marked);
      if (nxt !== -1 && nxt !== index) {
        commit({ ...grown, index: nxt });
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

    clearWatchdog();
    setStatus('loading');
    setPosition(0);
    setDuration(0);
    setEngineId(id);
    // No drawer forcing: the YouTube frame lives in the bar, so it is already
    // on screen whenever it plays and the drawer is free to stay shut.

    const engine = await getEngine(id);
    if (!engine) {
      setStatus('idle');
      return;
    }
    setSupportsVolume(engine.supportsVolume);
    await engine.load(track, autoplay);
    if (!autoplay) {
      setStatus('paused');
      return;
    }
    // Fall back to a pressable PLAY if the engine never confirms it started.
    // Only 'loading' is overwritten, so a state event that lands late still
    // wins and this cannot stomp real playback.
    watchdog.current = setTimeout(() => {
      watchdog.current = null;
      setStatus((s) => (s === 'loading' ? 'paused' : s));
    }, AUTOPLAY_GRACE_MS);
  }, [getEngine, clearWatchdog]);

  const advance = useCallback((dir: 1 | -1) => {
    const state = queueRef.current;
    // Forward goes through advanceRadio, which is plain nextIndex when radio
    // is off — so there is one path here, not a branch that can drift.
    // Backward never reseeds: PREV means "what I just heard".
    const { state: next, index } =
      dir === 1
        ? advanceRadio(state)
        : { state, index: prevIndex(state) };
    if (index === -1) {
      setStatus('idle');
      return;
    }
    commit({ ...next, index });
    void activate(index, true);
  }, [activate, commit]);

  useEffect(() => {
    advanceRef.current = advance;
  }, [advance]);

  const loadQueue = useCallback(
    (
      tracks: PlayerTrack[],
      startIndex = 0,
      autoplay = true,
      opts: { radio?: boolean; catalogue?: PlayerTrack[] } = {},
    ) => {
      const catalogue = opts.catalogue ?? [];
      /**
       * A remembered preference wins; the caller's flag is only the default for
       * a listener who has never touched the toggle. That is how HEAR THIS can
       * start a radio while a song embedded in a post does not.
       */
      const remembered = storedRadio();
      const radio = catalogue.length > 0 && (remembered ?? opts.radio ?? false);
      /**
       * Persist the first radio the listener actually gets, so that starting
       * one from HEAR THIS arms the autostart on their next visit — the
       * preference is meant to mean "has played a radio here", not merely
       * "has clicked the RADIO button".
       *
       * Only a `true` is written. Storing `false` for someone whose first
       * play was a post embed (no catalogue, so radio is off) would silently
       * disarm them forever.
       */
      if (remembered === null && radio) rememberRadio(true);
      const built = buildQueue(tracks, startIndex, { radio, catalogue });
      // Top up immediately, so the drawer shows a real "up next" before the
      // first track has even ended.
      const next = commit(topUp(built));
      if (next.index === -1) {
        setStatus('idle');
        return;
      }
      void activate(next.index, autoplay);
    },
    [activate, commit],
  );

  const playTrack = useCallback((index: number) => {
    const state = queueRef.current;
    if (index < 0 || index >= state.tracks.length) return;
    // Topping up here too: jumping to the last row of the queue should leave
    // the radio with something ahead of it, not strand it at the end.
    commit(topUp({ ...state, index }));
    void activate(index, true);
  }, [activate, commit]);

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

  const applyVolume = useCallback((pct: number) => {
    (Object.values(engines.current) as PlayerEngine[]).forEach((e) => e?.setVolume(pct));
  }, []);

  const setVolume = useCallback((pct: number) => {
    // Moving the slider means you want to hear something, so it lifts mute
    // rather than silently having no effect.
    setVolumeState(pct);
    volumeRef.current = pct;
    setMuted(false);
    mutedRef.current = false;
    applyVolume(pct);
  }, [applyVolume]);

  const toggleMute = useCallback(() => {
    const next = !mutedRef.current;
    setMuted(next);
    mutedRef.current = next;
    applyVolume(next ? 0 : volumeRef.current);
  }, [applyVolume]);

  const setRadio = useCallback((on: boolean) => {
    rememberRadio(on);
    // Topping up on the way on means the queue list fills the moment the
    // listener flips the switch, rather than at the end of the current track.
    commit(topUp(applyRadio(queueRef.current, on)));
  }, [commit]);

  // Tear every engine down when the app unmounts.
  useEffect(() => () => {
    clearWatchdog();
    (Object.values(engines.current) as PlayerEngine[]).forEach((e) => e?.destroy());
    engines.current = {};
  }, [clearWatchdog]);

  const value = useMemo<PlayerValue>(() => ({
    tracks: queue.tracks,
    index: queue.index,
    current: currentTrack(queue),
    status,
    engineId,
    position,
    duration,
    volume,
    muted,
    supportsVolume,
    drawerOpen,
    playableCount: playableCount(queue),
    radio: queue.radio,
    canRadio: queue.catalogue.length > 0,
    loadQueue,
    playTrack,
    toggle,
    next: () => advance(1),
    prev: () => advance(-1),
    stop,
    seek,
    setVolume,
    toggleMute,
    setRadio,
    setDrawerOpen,
    registerContainer,
  }), [
    queue, status, engineId, position, duration, volume, muted, supportsVolume,
    drawerOpen, loadQueue, playTrack, toggle, advance, stop, seek, setVolume,
    toggleMute, setRadio, registerContainer,
  ]);

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}
