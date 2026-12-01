export type EngineId = 'youtube' | 'spotify';

/** A row from music_links, normalised for playback. */
export interface PlayerTrack {
  id: string;
  title: string;
  artist?: string;
  platform: 'Spotify' | 'YouTube Music';
  url: string;
}

export type EngineEvent = 'ready' | 'state' | 'progress' | 'ended' | 'error';

export interface EngineStatePayload {
  playing: boolean;
}

export interface EngineProgressPayload {
  /** Seconds. */
  position: number;
  /** Seconds. 0 when the engine has not reported one yet. */
  duration: number;
}

/**
 * The dock talks to this and never to an SDK. Adding a third source later
 * (self-hosted audio) means implementing this interface, not changing the UI.
 */
export interface PlayerEngine {
  readonly id: EngineId;
  /**
   * Declared so the dock can disable a control instead of calling a method
   * that silently does nothing. Spotify's Embed API documents no volume
   * method; see the spec's open items.
   */
  readonly supportsVolume: boolean;
  mount(container: HTMLElement): Promise<void>;
  load(track: PlayerTrack, autoplay: boolean): Promise<void>;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  setVolume(pct: number): void;
  destroy(): void;
  /** Returns an unsubscribe function. */
  on(evt: EngineEvent, cb: (payload?: unknown) => void): () => void;
}
