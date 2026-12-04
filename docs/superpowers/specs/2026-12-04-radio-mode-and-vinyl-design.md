---
type: decision
date: 2026-12-04
project: sin-city
status: active
tags: [player, music-dock, radio, animation]
---

# Radio mode and the vinyl disc

Extends the native music dock (see
`2026-12-01-native-music-dock-design.md`) with endless playback and a
spinning record. No server work: `api/` is at 12 of 12 functions and this
design deliberately needs none of it.

## What was decided

1. **Radio reseeds from the site's own catalogue**, not from a
   recommendation API. A real related-tracks radio would need a server-held
   YouTube key folded into an existing `?action=`, a new `connect-src` host
   in the CSP, and Spotify's recommendations endpoint is closed to new
   apps. Rejected as disproportionate.
2. **Radio is an explicit `RADIO` toggle**, not a change to what PLAY does.
   It defaults **on** for the HEAR THIS catalogue and **off** for a track
   embedded in a post — a post embed carries one track and no catalogue, so
   an always-on radio would silently turn one song in a blog post into a
   whole-site listening session.
3. **Reseed order is a shuffle bag with no repeats.** The bag holds
   catalogue ids not yet served this cycle; it reshuffles only once empty.
   Nothing repeats while something unplayed remains, which is what makes a
   small catalogue read as a radio rather than a loop.
4. **The vinyl is a CSS/SVG disc**, not ASCII art and not a turntable
   scene. A CSS `rotate()` is GPU-composited and needs no JS tick, it can
   pause mid-rotation via `animation-play-state` instead of snapping back
   to zero, and a tonearm would duplicate the waveform scrubber's job.

## Where the logic lives

All of it in `src/lib/player/queue.ts`, as pure tested functions. The
alternative — reseeding inside `PlayerContext` — was rejected because the
one genuinely tricky interaction (bag exhaustion meeting tracks the engine
has marked unplayable) would then sit in a React provider where it cannot
be unit tested. The dock already pushed every testable decision out of the
provider for exactly this reason.

`QueueState` gains three fields:

| field | meaning |
| --- | --- |
| `radio` | is the queue endless |
| `catalogue` | the pool to reseed from; empty means radio has nothing to add |
| `bag` | shuffled catalogue ids not yet served this cycle |

`catalogue` is separate from `tracks` on purpose: `tracks` is the played
and upcoming list the drawer renders and it *grows* as the radio reseeds,
so a listener can scroll back through what they have heard. `catalogue` is
the fixed pool.

New functions, each unit tested:

- `shuffleBag(ids, rng)` — Fisher-Yates with an injectable `rng`, so the
  tests are deterministic. `Math.random()` is the default and is safe here:
  the `H5` weak-randomness check in `scripts/security-invariants.mjs` scans
  only `api/` and `lib/`, and only fires when `otp`, `token` or `secret`
  appears in the same file. Verified, not assumed.
- `setRadio(state, on, rng)` — refills the bag from the catalogue minus
  what is already queued when switching on; clears it when switching off.
- `topUp(state, rng)` — keeps `RADIO_LOOKAHEAD` playable tracks ahead of
  the index, appending from the bag and reshuffling once the bag empties.
  Skips ids already in `unplayable`.
- `advanceRadio(state, rng)` — the single entry point the provider calls,
  returning `{ state, index }`. With `radio` false it is exactly
  `nextIndex`, so there is one code path through the provider, not two.

### The bound that matters

`topUp` must terminate on a catalogue where every track is unplayable. It
refills the bag at most once per call and returns the state unchanged if
the refill yields nothing appendable. This is the same class of bug the
existing `step()` already guards with its `k <= n` walk, and it gets the
same treatment: an explicit bound plus its own test.

## The vinyl

A `<VinylDisc>` component in `src/components/player/VinylDisc.tsx`, sized
by prop so the same component serves a small disc in the bar and a large
one in the drawer.

- Grooves are concentric `<circle>` strokes; the centre label carries
  `YT` or `SP`.
- Rotation is one CSS keyframe, `animation-play-state: paused` when audio
  is not playing — so it holds its angle rather than resetting.
- `@media (prefers-reduced-motion: reduce)` drops the animation entirely
  and leaves a static disc.
- `aria-hidden`, because it reports nothing a screen reader needs that the
  transport buttons do not already say.

## Deliberately not included

- **No audio-reactive motion.** The disc spins at a constant rate. Web
  Audio cannot read a cross-origin iframe, so disc speed cannot track the
  music, and faking it with random numbers is the thing this project
  already rejected for the visualiser.
- **No cover art.** `music_links` has no artwork column and fetching one
  needs the API work ruled out above.

## Consequence worth stating

Spotify rows are ~30-second previews for a listener not logged in to
Spotify in the same browser. A radio over a Spotify-heavy catalogue
therefore serves 30 seconds per track. The dock already shows a `PREVIEW`
tag for those rows, so the UI does not promise more than it delivers.
