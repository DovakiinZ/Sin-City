/**
 * The record.
 *
 * Drawn rather than typed, and rotated by a single CSS transform on the
 * wrapping element — not on an inner <g>, because SVG transform-origin needs
 * transform-box juggling that browsers disagree about. The sheen is a sibling
 * overlay so it stays put while the disc turns, which is what makes the
 * rotation read as a record rather than a spinning picture of one.
 *
 * Every colour comes from a class in index.css, not from a fill="var(--x)"
 * presentation attribute: CSS variables are reliable in CSS rules and are not
 * substituted in presentation attributes.
 *
 * Nothing here is audio-reactive. Web Audio cannot read a cross-origin iframe,
 * so disc speed cannot track the music, and faking it with random numbers is
 * the thing this project already rejected for the visualiser.
 */
interface VinylDiscProps {
  /** Rendered size in px. The label is dropped below 64px, where it is mush. */
  size: number;
  spinning: boolean;
  /** Short platform code — 'YT' or 'SP'. */
  label?: string | null;
}

const GROOVES = [45, 41.5, 38, 34.5, 31, 27.5, 24];

export default function VinylDisc({ size, spinning, label }: VinylDiscProps) {
  const showLabel = size >= 64 && !!label;

  return (
    <span
      className={`dock-vinyl flex-shrink-0 ${spinning ? 'is-playing' : ''}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg className="dock-vinyl-spin" viewBox="0 0 100 100" width={size} height={size}>
        <circle className="dock-vinyl-body" cx="50" cy="50" r="49" />
        <circle className="dock-vinyl-rim" cx="50" cy="50" r="49" />
        {GROOVES.map((r) => (
          <circle key={r} className="dock-vinyl-groove" cx="50" cy="50" r={r} />
        ))}
        {/* The break in the grooves. Without one asymmetric mark a disc of
            concentric circles looks identical at every angle — i.e. still. */}
        <line className="dock-vinyl-mark" x1="50" y1="4" x2="50" y2="26" />
        <circle className="dock-vinyl-label" cx="50" cy="50" r="17" />
        {showLabel && (
          <text
            className="dock-vinyl-text"
            x="50" y="50" textAnchor="middle" dominantBaseline="central"
          >
            {label}
          </text>
        )}
        <circle className="dock-vinyl-hole" cx="50" cy="50" r="2.4" />
      </svg>
      <span className="dock-vinyl-sheen" />
    </span>
  );
}
