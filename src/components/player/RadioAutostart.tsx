import { useEffect, useRef } from 'react';
import { supabase } from '@/lib/supabase';
import { usePlayer } from '@/context/PlayerContext';
import { storedRadio } from '@/lib/player/preference';
import type { PlayerTrack } from '@/lib/player/types';

/**
 * Starts a radio for a returning listener without them pressing anything.
 *
 * Renders nothing. Mounted beside MusicDock, above the router, so it survives
 * route changes like the dock does.
 *
 * Why this is gated on a gesture at all: browsers refuse unmuted playback that
 * is not inside a user gesture, and there is no way around that — muting is not
 * an escape hatch either, because Spotify's embed exposes no volume control. So
 * the earliest honest moment to start is the visitor's first interaction with
 * the page, whatever it is. From their side there is no button to press.
 *
 * Two things make that work, and both are load-bearing:
 *
 *  1. **The catalogue is fetched up front, never inside the handler.** Awaiting
 *     a query in the gesture handler spends the gesture before load() runs, and
 *     the engine then refuses to start. If the fetch has not landed by the first
 *     interaction we simply wait for the next one.
 *  2. **Only a listener who has already chosen RADIO is armed** (a stored `true`
 *     is the opt-in), so a first-time reader is never ambushed by sound, and no
 *     query is issued for them at all.
 *
 * Even so, a mobile browser may still refuse the first programmatic play
 * because mounting the SDK is itself async. PlayerContext's autoplay watchdog
 * covers that: the dock falls back to a pressable PLAY rather than hanging.
 */
export default function RadioAutostart() {
  const player = usePlayer();

  /**
   * The provider's value object changes on every tick of playback, so the
   * effect reads the player through a ref and depends on nothing. Listing
   * `player` would re-run it — re-fetching and re-binding — several times a
   * second.
   */
  const playerRef = useRef(player);
  playerRef.current = player;

  const catalogue = useRef<PlayerTrack[] | null>(null);
  const fired = useRef(false);

  useEffect(() => {
    if (storedRadio() !== true) return;

    let cancelled = false;

    void (async () => {
      const { data, error } = await supabase
        .from('music_links')
        .select('id, url, title, platform')
        // `.not(is_hidden, is, true)` rather than `.eq(false)`: an older row
        // can have a NULL here, and HEAR THIS counts those as visible.
        .not('is_hidden', 'is', true);

      if (cancelled || error || !data?.length) return;
      catalogue.current = data.map((row) => ({
        id: row.id as string,
        title: row.title as string,
        platform: row.platform as PlayerTrack['platform'],
        url: row.url as string,
      }));
    })();

    const start = () => {
      if (fired.current) return;
      // Something is already queued — HEAR THIS, a post embed, a mood
      // playlist. Never hijack a queue the listener chose.
      if (playerRef.current.tracks.length > 0) {
        fired.current = true;
        detach();
        return;
      }
      const tracks = catalogue.current;
      if (!tracks?.length) return; // fetch still in flight; try the next gesture

      fired.current = true;
      const startIndex = Math.floor(Math.random() * tracks.length);
      playerRef.current.loadQueue(tracks, startIndex, true, {
        radio: true,
        catalogue: tracks,
      });
      detach();
    };

    function detach() {
      document.removeEventListener('pointerdown', start, true);
      document.removeEventListener('keydown', start, true);
    }

    // Capture phase, so a click on a button that stops propagation still arms
    // the radio. pointerdown rather than click: it fires earlier and covers
    // touch, mouse and pen in one listener.
    document.addEventListener('pointerdown', start, true);
    document.addEventListener('keydown', start, true);

    return () => {
      cancelled = true;
      detach();
    };
  }, []);

  return null;
}
