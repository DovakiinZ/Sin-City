import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Music, Play, Pause, SkipBack, SkipForward, Square } from 'lucide-react';
import { usePlayer } from '@/context/PlayerContext';
import { WAVEFORM_BLOCKS, waveformLevels } from '@/lib/player/waveform';

/** Bar counts: the scrub is wide on desktop, so two densities. */
const BARS = 52;

function fmt(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * The persistent player, in the CRT Deluxe treatment.
 *
 * Mounted once in App.tsx outside the router — see the comment there; mounting
 * it inside a page component tears down playback on every route change.
 *
 * Both engine containers are always mounted and shown or hidden with CSS.
 * Rendering them conditionally would unmount the SDK iframe on every platform
 * switch, and an iframe cannot be reparented or remounted without losing its
 * player.
 *
 * The YouTube frame lives in the bar rather than the drawer, because audio-only
 * YouTube playback breaks their terms: keeping it in the bar means it stays
 * visible at all times and the drawer can always be collapsed.
 */
export default function MusicDock() {
  const p = usePlayer();
  const { registerContainer } = p;

  const ytRef = useCallback(
    (el: HTMLDivElement | null) => registerContainer('youtube', el),
    [registerContainer],
  );
  const spRef = useCallback(
    (el: HTMLDivElement | null) => registerContainer('spotify', el),
    [registerContainer],
  );

  const playing = p.status === 'playing';
  const onYouTube = p.engineId === 'youtube';

  /**
   * The signature is derived from the track id, so it only changes when the
   * track does — not on every progress tick.
   */
  const levels = useMemo(
    () => waveformLevels(p.current?.id ?? '', BARS),
    [p.current?.id],
  );

  const played = p.duration > 0 ? Math.round((p.position / p.duration) * levels.length) : 0;
  const waveform = useMemo(() => {
    const chars = levels.map((l) => WAVEFORM_BLOCKS[l]);
    return { done: chars.slice(0, played).join(''), todo: chars.slice(played).join('') };
  }, [levels, played]);

  const onScrub = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!p.duration) return;
    const r = e.currentTarget.getBoundingClientRect();
    p.seek(p.duration * ((e.clientX - r.left) / r.width));
  };

  /**
   * Publish the bar's measured height so the page can reserve room for it.
   * A hard-coded padding would be wrong in at least three states: the bar
   * grows by 128px of video for YouTube rows, it stacks taller on narrow
   * screens, and it is absent entirely when the catalogue is empty.
   *
   * The drawer is deliberately NOT measured — it overlays content when open,
   * rather than shoving the whole feed down by 320px.
   */
  const barRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = barRef.current;
    const root = document.documentElement;
    if (!el) {
      root.style.removeProperty('--dock-h');
      return;
    }
    const apply = () => root.style.setProperty('--dock-h', `${el.offsetHeight}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty('--dock-h');
    };
    // Re-attached when the dock appears or disappears.
  }, [p.tracks.length === 0]);

  // An empty catalogue gets no dock at all, rather than dead controls.
  if (p.tracks.length === 0) return null;

  return (
    <div className="dock-crt fixed bottom-0 left-0 right-0 z-40 bg-background border-t">
      <div className="max-w-5xl mx-auto px-4">

        {/* ---- drawer: the Spotify embed and the queue ---- */}
        <div
          className="overflow-hidden transition-all duration-200"
          style={{ maxHeight: p.drawerOpen ? 320 : 0 }}
        >
          <div className="py-3 flex flex-col gap-3">
            {/* Always mounted; collapsed by height so the iframe survives.
                Clipping the drawer does not stop audio — only unmounting would. */}
            <div className={p.engineId === 'spotify' ? 'block' : 'h-0 overflow-hidden'}>
              <div ref={spRef} className="w-full max-w-md" />
            </div>

            <div>
              <div className="flex items-baseline justify-between gap-3 mb-2">
                <pre className="ascii-dim text-[9px] tracking-[0.2em]">— QUEUE —</pre>
                <pre className="ascii-dim text-[9px] tabular-nums">
                  {p.index + 1}/{p.tracks.length}
                </pre>
              </div>
              {/* Two columns from md up. With a 1000px dock a single column
                  stranded the platform tag ~700px from its own title; halving
                  the row width keeps the tag with the track it belongs to and
                  halves the scrolling. */}
              <div className="max-h-48 overflow-y-auto pr-1">
                <div className="grid md:grid-cols-2 gap-x-6 gap-y-px">
                  {p.tracks.map((t, i) => (
                    <button
                      key={t.id}
                      onClick={() => p.playTrack(i)}
                      title={t.artist ? `${t.title} — ${t.artist}` : t.title}
                      className={`dock-queue-row w-full flex items-center gap-3 pl-2 pr-2 py-[5px] text-left text-xs transition-colors ${
                        i === p.index
                          ? 'is-current ascii-highlight dock-bloom-soft'
                          : 'ascii-nav-link hover:ascii-highlight'
                      }`}
                    >
                      <span className="ascii-dim tabular-nums text-[10px] w-5 flex-shrink-0">
                        {String(i + 1).padStart(2, '0')}
                      </span>
                      {/* dir="auto" so Arabic titles lay out right-to-left
                          instead of mangling their punctuation and numerals. */}
                      <span className="flex-1 min-w-0 truncate" dir="auto">
                        {t.title}
                      </span>
                      {t.artist && (
                        <span
                          className="ascii-dim text-[10px] truncate max-w-[7rem] hidden lg:inline"
                          dir="auto"
                        >
                          {t.artist}
                        </span>
                      )}
                      <span className="ascii-dim text-[9px] w-5 text-right flex-shrink-0">
                        {t.platform === 'Spotify' ? 'SP' : 'YT'}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* ---- bar ---- */}
        <div ref={barRef} className="py-2 flex flex-col gap-2">

          <div className="flex items-center gap-3 min-w-0">
            {/* The YouTube frame: always mounted, widened only when active so
                it is on screen for the whole time it plays. */}
            <div className={onYouTube ? 'w-[128px] flex-shrink-0' : 'w-0 overflow-hidden'}>
              <div
                className="w-full aspect-video bg-black ascii-box overflow-hidden"
                title="YouTube requires the video to stay visible while it plays"
              >
                <div ref={ytRef} className="w-full h-full" />
              </div>
            </div>

            {!onYouTube && (
              <span
                className={`dock-eq ascii-highlight flex-shrink-0 ${playing ? 'is-playing' : ''}`}
                aria-hidden="true"
              >
                <i /><i /><i /><i />
              </span>
            )}

            <div className="min-w-0 flex-1">
              <pre
                className={`dock-bloom text-sm font-bold truncate ${
                  playing ? 'dock-flicker' : ''
                }`}
                dir="auto"
              >
                {p.current?.title ?? '—'}
                <span className={`dock-cursor ${playing ? '' : 'is-idle'}`} />
              </pre>
              <div className="flex items-center gap-2 min-w-0">
                <pre className="ascii-dim text-[10px] truncate" dir="auto">
                  {p.current?.artist ? `${p.current.artist} — ` : ''}
                  {p.current?.platform ?? ''}
                </pre>
                {/* Logged-out Spotify listeners get a ~30s preview, not the
                    track. Confirmed in the browser, where the embed shows its
                    own "Preview" chip and reports a 29s duration. */}
                {p.engineId === 'spotify' && (
                  <span
                    className="ascii-dim text-[8px] tracking-[0.12em] border px-1 flex-shrink-0"
                    style={{ borderColor: 'hsl(var(--ascii-border) / 0.5)' }}
                    title="Spotify plays a ~30 second preview unless you are logged in to Spotify in this browser"
                  >
                    PREVIEW
                  </span>
                )}
              </div>
            </div>

            <pre className="ascii-dim text-[10px] tabular-nums flex-shrink-0 hidden sm:block">
              {fmt(p.position)}/{fmt(p.duration)}
            </pre>
          </div>

          {/* The signature. Deterministic per track — not audio analysis, which
              a cross-origin iframe makes impossible. */}
          <div
            onClick={onScrub}
            className="cursor-pointer overflow-hidden leading-none"
            title="Click to seek"
          >
            <pre className="text-[15px] leading-none whitespace-nowrap">
              <span className="dock-bloom">{waveform.done}</span>
              <span className="ascii-dim opacity-60">{waveform.todo}</span>
            </pre>
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <pre className="ascii-dim text-[10px] tabular-nums sm:hidden">
              {fmt(p.position)}/{fmt(p.duration)}
            </pre>

            <div className="flex items-center gap-1">
              <button onClick={p.prev} aria-label="Previous"
                className="ascii-nav-link hover:ascii-highlight p-1.5 ascii-box">
                <SkipBack className="w-3.5 h-3.5" />
              </button>
              <button onClick={p.toggle} aria-label={playing ? 'Pause' : 'Play'}
                className="ascii-nav-link hover:ascii-highlight p-1.5 px-3 ascii-box">
                {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              </button>
              <button onClick={p.next} aria-label="Next"
                className="ascii-nav-link hover:ascii-highlight p-1.5 ascii-box">
                <SkipForward className="w-3.5 h-3.5" />
              </button>
              <button onClick={p.stop} aria-label="Stop"
                className="ascii-nav-link hover:ascii-highlight p-1.5 ascii-box">
                <Square className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-2">
              {onYouTube && (
                <span
                  className={`dock-eq ascii-highlight ${playing ? 'is-playing' : ''}`}
                  aria-hidden="true"
                >
                  <i /><i /><i /><i />
                </span>
              )}
              <label className="flex items-center gap-1">
                <pre className="ascii-dim text-[9px]">VOL</pre>
                <input
                  type="range" min={0} max={100} value={p.volume}
                  disabled={!p.supportsVolume}
                  title={p.supportsVolume
                    ? 'Volume'
                    : 'Spotify exposes no volume control — use the embed or your system volume'}
                  onChange={(e) => p.setVolume(Number(e.target.value))}
                  className="w-14 disabled:opacity-30"
                  aria-label="Volume"
                />
              </label>
              <button
                onClick={() => p.setDrawerOpen(!p.drawerOpen)}
                title="Queue"
                className="ascii-nav-link hover:ascii-highlight text-[10px] px-2 py-1 ascii-box"
              >
                {p.drawerOpen ? 'COLLAPSE' : 'EXPAND'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
