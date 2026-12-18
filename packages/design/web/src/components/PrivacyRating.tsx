import { Icon } from "./Icon"

/** One segment's answer: no link, a weak one, a direct one, or a read that could not tell. "mark"
 *  draws the segment in the current text color, to point at the question it answers. */
export type PrivacyTone = "clear" | "weak" | "direct" | "unknown" | "mark"

export interface PrivacyRingProps {
  /** Clockwise from the top: linked to you, onchain activity, public identity. */
  tones: readonly [PrivacyTone, PrivacyTone, PrivacyTone]
  size?: number
}

const OUTER = 9
/** The frame's band: the inner edge at 62% of the radius. */
const INNER = OUTER * 0.62
/** Each segment spans 120° less a 12.6° gap, centered on the gaps at 0°, 120° and 240°. */
const HALF_GAP = 6.3

const point = (radius: number, deg: number) => {
  const rad = ((deg - 90) * Math.PI) / 180
  return `${(9 + radius * Math.cos(rad)).toFixed(3)} ${(9 + radius * Math.sin(rad)).toFixed(3)}`
}

/** Segment `i`, clockwise from the top, as a filled band with square ends, so segments never overlap. */
const segment = (i: number) => {
  const from = i * 120 + HALF_GAP
  const to = (i + 1) * 120 - HALF_GAP
  return [
    `M ${point(OUTER, from)}`,
    `A ${OUTER} ${OUTER} 0 0 1 ${point(OUTER, to)}`,
    `L ${point(INNER, to)}`,
    `A ${INNER} ${INNER} 0 0 0 ${point(INNER, from)}`,
    "Z",
  ].join(" ")
}

const SEGMENTS = [0, 1, 2].map(segment)

/** Three segments, one per privacy question, each in its answer's tone. */
export function PrivacyRing({ tones, size = 18 }: PrivacyRingProps) {
  return (
    <svg className="zkm-privacy-ring" width={size} height={size} viewBox="0 0 18 18" aria-hidden>
      {tones.map((tone, i) => (
        <path key={i} d={SEGMENTS[i]} data-tone={tone} />
      ))}
    </svg>
  )
}

export interface PrivacyRatingProps {
  tones: PrivacyRingProps["tones"]
  /** The level, as "High". */
  label: string
  /** "inline" sits in a row's trailing slot; "pill" is an outlined capsule, as in a page header. */
  variant?: "inline" | "pill"
  /** Shows the ring alone; the label stays the accessible name. */
  hideLabel?: boolean
  /** A trailing chevron, as on a row that opens. */
  chevron?: boolean
  /** Makes the rating a button, as one that opens the explainer. Only the pill lights under the
   *  pointer; an inline rating sits in a row that lights on its own. */
  onClick?: () => void
  ariaLabel?: string
}

/** A privacy ring with its level's name. */
export function PrivacyRating({
  tones,
  label,
  variant = "inline",
  hideLabel = false,
  chevron = false,
  onClick,
  ariaLabel,
}: PrivacyRatingProps) {
  const className = `zkm-privacy-rating zkm-privacy-rating--${variant}`
  const body = (
    <>
      <PrivacyRing tones={tones} />
      {!hideLabel && <span className="zkm-privacy-rating__label">{label}</span>}
      {chevron && <Icon name="chevron-right" size={16} className="zkm-privacy-rating__chevron" />}
    </>
  )
  return onClick ? (
    <button
      type="button"
      className={`zkm-btn-reset zkm-pressable ${
        variant === "pill" ? "zkm-hover " : ""
      }${className}`}
      aria-label={ariaLabel ?? (hideLabel ? label : undefined)}
      onClick={onClick}
    >
      {body}
    </button>
  ) : (
    <span
      className={className}
      role={hideLabel ? "img" : undefined}
      aria-label={hideLabel ? label : undefined}
    >
      {body}
    </span>
  )
}
