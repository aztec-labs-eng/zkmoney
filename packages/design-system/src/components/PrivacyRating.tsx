import { Icon } from "./Icon"

export type PrivacyTone = "clear" | "weak" | "direct" | "unknown" | "mark"

export interface PrivacyRingProps {
  tones: readonly [PrivacyTone, PrivacyTone, PrivacyTone]
  size?: number
}

const OUTER = 9
const INNER = OUTER * 0.62
const HALF_GAP = 6.3

const point = (radius: number, deg: number) => {
  const rad = ((deg - 90) * Math.PI) / 180
  return `${(9 + radius * Math.cos(rad)).toFixed(3)} ${(9 + radius * Math.sin(rad)).toFixed(3)}`
}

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
  label: string
  variant?: "inline" | "pill"
  hideLabel?: boolean
  chevron?: boolean
  onClick?: () => void
  ariaLabel?: string
}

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
