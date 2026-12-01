import { useCallback } from 'react';
import { Music, Play, Pause, SkipBack, SkipForward, Square } from 'lucide-react';
import { usePlayer } from '@/context/PlayerContext';

const BAR_WIDTH = 30;

function fmt(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * The persistent player. Mounted once in App.tsx outside the router — see the
 * comment there; mounting it inside a page component tears down playback on
 * every route change.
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
  const filled = p.duration > 0 ? Math.round((p.position / p.duration) * BAR_WIDTH) : 0;

  const onScrub = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!p.duration) return;
    const r = e.currentTarget.getBoundingClientRect();
    p.seek(p.duration * ((e.clientX - r.left) / r.width));
  };

  // An empty catalogue gets no dock at all, rather than dead controls.
  if (p.tracks.length === 0) return null;

  return (
    <div
      className="fixed bottom-0 left-0 right-0 z-40 bg-background border-t"
      style={{ borderColor: 'hsl(var(--ascii-border))' }}
    >
      <div className="max-w-5xl mx-auto px-4">

        {/* ---- drawer: the Spotify embed and the queue ---- */}
        <div
          className="overflow-hidden transition-all duration-200"
          style={{ maxHeight: p.drawerOpen ? 320 : 0 }}
        >
          <div className="py-3 flex flex-col gap-3">
            {/* Always mounted; hidden by width so the iframe survives. Clipping
                the drawer does not stop audio — only unmounting would. */}
            <div className={p.engineId === 'spotify' ? 'block' : 'h-0 overflow-hidden'}>
              <div ref={spRef} className="w-full max-w-md" />
            </div>

            <div>
              <pre className="ascii-dim text-[9px] mb-2">— QUEUE —</pre>
              <div className="max-h-44 overflow-y-auto">
                {p.tracks.map((t, i) => (
                  <button
                    key={t.id}
                    onClick={() => p.playTrack(i)}
                    className={`w-full flex items-center gap-2 px-1 py-1 text-left text-xs ascii-nav-link hover:ascii-highlight ${
                      i === p.index ? 'ascii-highlight' : ''
                    }`}
                  >
                    <span className="ascii-dim tabular-nums">
                      {String(i + 1).padStart(2, '0')}
                    </span>
                    <span className="flex-1 min-w-0 truncate">
                      {t.title}
                      {t.artist ? ` — ${t.artist}` : ''}
                    </span>
                    <span className="ascii-dim text-[9px]">
                      {t.platform === 'Spotify' ? 'SP' : 'YT'}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* ---- bar ---- */}
        <div className="py-2 flex flex-col md:grid md:grid-cols-[1fr_2fr_1fr] md:items-center gap-2 md:gap-4">

          <div className="flex items-center gap-2 min-w-0">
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
              <div className="w-9 h-9 flex-shrink-0 ascii-box flex items-center justify-center">
                <Music className={`w-4 h-4 ascii-highlight ${playing ? 'animate-pulse' : ''}`} />
              </div>
            )}

            <div className="min-w-0">
              <pre className="ascii-highlight text-xs font-bold truncate">
                {p.current?.title ?? '—'}
              </pre>
              <pre className="ascii-dim text-[10px] truncate">
                {p.current?.platform ?? ''}
                {p.current?.artist ? ` · ${p.current.artist}` : ''}
              </pre>
            </div>
          </div>

          <div className="flex flex-col gap-1 min-w-0">
            <div className="flex items-center justify-center gap-1">
              <button onClick={p.prev} aria-label="Previous"
                className="ascii-nav-link hover:ascii-highlight p-1.5 ascii-box">
                <SkipBack className="w-3.5 h-3.5" />
              </button>
              <button onClick={p.toggle} aria-label={playing ? 'Pause' : 'Play'}
                className="ascii-nav-link hover:ascii-highlight p-1.5 ascii-box px-3">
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
              <pre className="ascii-dim text-[10px] tabular-nums">{fmt(p.position)}</pre>
              <div onClick={onScrub} className="flex-1 min-w-0 cursor-pointer overflow-hidden">
                <pre className="text-[11px] leading-none whitespace-nowrap">
                  <span className="ascii-highlight">{'▓'.repeat(Math.max(0, filled))}</span>
                  <span className="ascii-dim">{'░'.repeat(Math.max(0, BAR_WIDTH - filled))}</span>
                </pre>
              </div>
              <pre className="ascii-dim text-[10px] tabular-nums">{fmt(p.duration)}</pre>
            </div>
          </div>

          <div className="flex items-center justify-start md:justify-end gap-2">
            <label className="flex items-center gap-1">
              <pre className="ascii-dim text-[9px]">VOL</pre>
              <input
                type="range" min={0} max={100} value={p.volume}
                disabled={!p.supportsVolume}
                title={p.supportsVolume ? 'Volume' : 'Spotify exposes no volume control — use the embed or your system volume'}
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
  );
}
