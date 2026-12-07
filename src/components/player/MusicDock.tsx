import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  ChevronDown, ChevronUp, Play, Pause, SkipBack, SkipForward, Square,
  Volume2, VolumeX,
} from 'lucide-react';
import { usePlayer } from '@/context/PlayerContext';
import VinylDisc from './VinylDisc';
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
 *
 * The dock has three heights, and the same DOM serves all three:
 *
 *   collapsed  the identity row alone — disc, title, play/pause, chevron
 *   expanded   + the waveform and the transport row
 *   drawer     + the vinyl, the Spotify embed and the queue
 *
 * The identity row IS the collapsed strip — it is not a second, smaller
 * rendering of it. That is what keeps the YouTube frame on screen while the
 * dock is collapsed: the frame sits in that row, which is never unmounted and
 * never hidden, so collapsing cannot turn a video into audio-only playback.
 * Only the rows *below* it come and go.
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
  const collapsed = p.collapsed;
  const onYouTube = p.engineId === 'youtube';
  const platformCode = p.current
    ? (p.current.platform === 'Spotify' ? 'SP' : 'YT')
    : null;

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
   * A hard-coded padding would be wrong in at least four states: the bar
   * grows by 128px of video for YouTube rows, it stacks taller on narrow
   * screens, it collapses to a single strip, and it is absent entirely when
   * the catalogue is empty. The ResizeObserver covers the collapse for free —
   * the observed element is the same one in both states, so no dependency on
   * `collapsed` is needed here.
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
            <div className="flex items-center gap-4">
              {/* Shown for both engines, so a YouTube row gets a record too —
                  its video lives in the bar, which leaves this space free. */}
              <VinylDisc size={124} spinning={playing} label={platformCode} />

              {/* Always mounted; collapsed by height so the iframe survives.
                  Clipping the drawer does not stop audio — only unmounting
                  would. */}
              <div
                className={
                  p.engineId === 'spotify'
                    ? 'block flex-1 min-w-0'
                    : 'h-0 overflow-hidden'
                }
              >
                <div ref={spRef} className="w-full max-w-md" />
              </div>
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
                      // The radio re-serves the catalogue once its bag
                      // empties, so an id can appear twice in this list.
                      key={`${i}:${t.id}`}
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
        <div
          ref={barRef}
          className={`flex flex-col gap-2 ${collapsed ? 'py-1' : 'py-2'}`}
        >

          {/* ---- the identity row, which is also the collapsed strip ---- */}
          <div className="flex items-center gap-3 min-w-0">
            {/* The YouTube frame: always mounted, widened only when active so
                it is on screen for the whole time it plays — collapsed
                included, which is why this row is the one that never goes
                away. Narrower when collapsed, so the strip stays a strip. */}
            <div
              className={
                onYouTube
                  ? `${collapsed ? 'w-[96px]' : 'w-[128px]'} flex-shrink-0`
                  : 'w-0 overflow-hidden'
              }
            >
              <div
                className="w-full aspect-video bg-black ascii-box overflow-hidden"
                title="YouTube requires the video to stay visible while it plays"
              >
                <div ref={ytRef} className="w-full h-full" />
              </div>
            </div>

            {/* The disc replaces the equaliser here rather than joining it:
                both say only "is it playing", and two of those is noise. The
                equaliser survives in the control row for YouTube rows, where
                this slot is taken by the video. */}
            {!onYouTube && (
              <VinylDisc
                size={collapsed ? 26 : 38}
                spinning={playing}
                label={platformCode}
              />
            )}

            {/* Collapsed, the whole title block opens the dock. The chevron
                beside it is the labelled control; this is just the large,
                obvious target that a strip reading "tap me" needs. */}
            <div
              className={`min-w-0 flex-1 ${collapsed ? 'cursor-pointer' : ''}`}
              onClick={collapsed ? () => p.setCollapsed(false) : undefined}
            >
              <pre
                className={`dock-bloom text-sm font-bold truncate ${
                  playing ? 'dock-flicker' : ''
                }`}
                dir="auto"
              >
                {p.current?.title ?? '—'}
                <span className={`dock-cursor ${playing ? '' : 'is-idle'}`} />
              </pre>
              {/* The second line is what keeps the strip one line tall, so it
                  belongs to the expanded dock. The title alone already says
                  what is playing. */}
              <div className={`flex items-center gap-2 min-w-0 ${collapsed ? 'hidden' : ''}`}>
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

            {/* Collapsed, PLAY is the one transport control on the strip: a
                radio can start itself on a returning listener's first tap, so
                silencing it must not cost them a trip through EXPAND. */}
            {collapsed && (
              <button onClick={p.toggle} aria-label={playing ? 'Pause' : 'Play'}
                className="dock-ctl ascii-nav-link hover:ascii-highlight p-1.5 ascii-box flex-shrink-0">
                {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              </button>
            )}

            <button
              onClick={() => p.setCollapsed(!collapsed)}
              aria-expanded={!collapsed}
              aria-label={collapsed ? 'Open the player' : 'Collapse the player'}
              title={collapsed ? 'Open the player' : 'Collapse the player'}
              className="dock-ctl ascii-nav-link hover:ascii-highlight p-1.5 ascii-box flex-shrink-0"
            >
              {collapsed
                ? <ChevronUp className="w-3.5 h-3.5" />
                : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>

          {/* Everything below the identity row is the expanded dock. Safe to
              unmount: neither engine container lives down here — the YouTube
              frame is in the row above and the Spotify embed is in the
              drawer, which is clipped rather than unmounted. */}
          {!collapsed && (
            <>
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
                  className="dock-ctl ascii-nav-link hover:ascii-highlight p-1.5 ascii-box">
                  <SkipBack className="w-3.5 h-3.5" />
                </button>
                <button onClick={p.toggle} aria-label={playing ? 'Pause' : 'Play'}
                  className="dock-ctl ascii-nav-link hover:ascii-highlight p-1.5 px-3 ascii-box">
                  {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                </button>
                <button onClick={p.next} aria-label="Next"
                  className="dock-ctl ascii-nav-link hover:ascii-highlight p-1.5 ascii-box">
                  <SkipForward className="w-3.5 h-3.5" />
                </button>
                <button onClick={p.stop} aria-label="Stop"
                  className="dock-ctl ascii-nav-link hover:ascii-highlight p-1.5 ascii-box">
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
                {/* Mute is volume 0, so it shares Spotify's limitation exactly:
                    the Embed controller exposes no volume method, and a
                    cross-origin iframe cannot be silenced from outside it.
                    Disabled with the reason rather than hidden, matching the
                    slider beside it. */}
                <button
                  onClick={p.toggleMute}
                  disabled={!p.supportsVolume}
                  aria-pressed={p.muted}
                  aria-label={p.muted ? 'Unmute' : 'Mute'}
                  title={
                    p.supportsVolume
                      ? (p.muted ? 'Unmute' : 'Mute')
                      : 'Spotify exposes no volume or mute control — use the embed or your system volume'
                  }
                  className={`dock-ctl p-1.5 ascii-box transition-colors disabled:opacity-30 ${
                    p.muted ? 'ascii-highlight dock-bloom-soft' : 'ascii-nav-link hover:ascii-highlight'
                  }`}
                >
                  {p.muted
                    ? <VolumeX className="w-3.5 h-3.5" />
                    : <Volume2 className="w-3.5 h-3.5" />}
                </button>
                <label className="flex items-center gap-1">
                  <pre className="ascii-dim text-[9px]">VOL</pre>
                  <input
                    type="range" min={0} max={100} value={p.muted ? 0 : p.volume}
                    disabled={!p.supportsVolume}
                    title={p.supportsVolume
                      ? 'Volume'
                      : 'Spotify exposes no volume control — use the embed or your system volume'}
                    onChange={(e) => p.setVolume(Number(e.target.value))}
                    className="w-14 disabled:opacity-30"
                    aria-label="Volume"
                  />
                </label>
                {/* Disabled rather than hidden when there is no catalogue to
                    reseed from — the same treatment the volume slider gets on
                    Spotify, so the control explains itself instead of
                    disappearing. */}
                <button
                  onClick={() => p.setRadio(!p.radio)}
                  disabled={!p.canRadio}
                  aria-pressed={p.radio}
                  title={
                    p.canRadio
                      ? 'Radio — keeps playing, shuffled, with no repeats until the whole catalogue has been heard'
                      : 'Radio needs the song catalogue — start playback from HEAR THIS'
                  }
                  className={`dock-ctl text-[10px] px-2 py-1 ascii-box transition-colors disabled:opacity-30 ${
                    p.radio
                      ? 'ascii-highlight dock-bloom-soft'
                      : 'ascii-nav-link hover:ascii-highlight'
                  }`}
                >
                  RADIO{p.radio ? ' ●' : ''}
                </button>
                {/* Labelled QUEUE rather than EXPAND/COLLAPSE now that the
                    chevron in the row above owns the dock's own collapse —
                    two controls both called EXPAND is a guessing game. */}
                <button
                  onClick={() => p.setDrawerOpen(!p.drawerOpen)}
                  aria-expanded={p.drawerOpen}
                  title="The queue, and the Spotify embed"
                  className="dock-ctl ascii-nav-link hover:ascii-highlight text-[10px] px-2 py-1 ascii-box"
                >
                  {p.drawerOpen ? 'QUEUE ▴' : 'QUEUE ▾'}
                </button>
              </div>
            </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
