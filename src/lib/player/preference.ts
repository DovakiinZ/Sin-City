/**
 * The listener's remembered RADIO choice.
 *
 * Its own module because two consumers need it and must agree on the key:
 * PlayerContext (which writes it) and the autostart, which treats a stored
 * `true` as the opt-in for starting a radio without being asked.
 *
 * Every access is wrapped: localStorage does not merely return null when it is
 * unavailable, it throws outright — Safari private mode, blocked cookies, some
 * embedded webviews. A listener who blocks storage still gets a working dock,
 * just no memory across reloads.
 */
const RADIO_KEY = 'cc_player_radio';

/** true/false as stored, or null when the listener has never set one. */
export function storedRadio(): boolean | null {
  try {
    return parseRadio(localStorage.getItem(RADIO_KEY));
  } catch {
    return null;
  }
}

export function rememberRadio(on: boolean): void {
  try {
    localStorage.setItem(RADIO_KEY, on ? '1' : '0');
  } catch {
    /* No memory across reloads is an acceptable degradation. */
  }
}

/**
 * Split out so the stored-value handling is testable without a DOM. Anything
 * that is not exactly '1' or '0' is treated as unset rather than as false —
 * a corrupt or hand-edited value should fall back to the caller's default,
 * not silently disable the feature.
 */
export function parseRadio(raw: string | null): boolean | null {
  if (raw === '1') return true;
  if (raw === '0') return false;
  return null;
}
