import type { CSSProperties, ReactNode } from "react"
import { Icon } from "./Icon"

export interface ShimmerProps {
  /** false renders children untouched at full opacity. Default true. */
  active?: boolean
  children: ReactNode
  className?: string
  style?: CSSProperties
}

/**
 * Loading shimmer: dims its children to 35% opacity and sweeps a white
 * highlight band across them every 1.4s while active.
 */
export function Shimmer({ active = true, children, className, style }: ShimmerProps) {
  return (
    <div
      className={["zkm-shimmer", active ? "zkm-shimmer--active" : "", className].filter(Boolean).join(" ")}
      style={style}
    >
      <div className="zkm-shimmer__content">{children}</div>
      {active && <div className="zkm-shimmer__band" />}
    </div>
  )
}

export interface DoubleCheckIconProps {
  /** Default success green #56E79D. */
  color?: string
  size?: number
}

/** "✓✓" delivered/settled marker (MicroDoubleCheckIconShape). */
export function DoubleCheckIcon({ color = "#56E79D", size = 14 }: DoubleCheckIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        fill={color}
        d="M7.55551 4.84156C7.71641 4.60082 8.04199 4.53555 8.28305 4.69606C8.5243 4.85689 8.58939 5.18332 8.42855 5.42457L4.92855 10.6746C4.84131 10.8053 4.70021 10.8905 4.54379 10.906C4.38736 10.9215 4.23214 10.8657 4.12094 10.7546L2.02035 8.65406C1.81576 8.44904 1.81556 8.11678 2.02035 7.91188C2.22538 7.70685 2.55849 7.70685 2.76352 7.91188L4.41 9.55934L7.55551 4.84156Z"
      />
      <path
        fill={color}
        d="M11.289 4.84154C11.4499 4.60081 11.7755 4.53549 12.0165 4.69604C12.2578 4.85687 12.3229 5.1833 12.162 5.42455L8.66202 10.6746C8.5748 10.8053 8.43366 10.8905 8.27726 10.906C8.12084 10.9215 7.96561 10.8657 7.8544 10.7546L5.75382 8.65404C5.54917 8.44901 5.54897 8.11677 5.75382 7.91186C5.95884 7.70683 6.29196 7.70683 6.49698 7.91186L8.14347 9.55932L11.289 4.84154Z"
      />
    </svg>
  )
}

export interface SpinnerProps {
  size?: number
  /** Default secondary text color. */
  color?: string
  /** Seconds per revolution. Default 1.4. */
  period?: number
}

/** Open-arc pending spinner: 80% stroke arc with round caps, rotating continuously. */
export function Spinner({ size = 10, color = "var(--text-secondary)", period = 1.4 }: SpinnerProps) {
  const strokeWidth = Math.max(1.5, size * 0.12)
  const r = (size - strokeWidth) / 2
  const circumference = 2 * Math.PI * r
  return (
    <svg
      className="zkm-spinner-icon"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      fill="none"
      style={{ animationDuration: `${period}s` }}
      aria-label="Loading"
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeDasharray={`${circumference * 0.8} ${circumference * 0.2}`}
      />
    </svg>
  )
}

export interface GlassRowCardProps {
  children: ReactNode
  /** Gap between rows. Default 16. */
  rowSpacing?: number
  /** Inner padding. Default "16px 20px". */
  padding?: number | string
  /** Corner radius. Default 12. */
  radius?: number
  className?: string
  style?: CSSProperties
}

/** Translucent card (white @ 5%) stacking rows vertically — settings groups, detail lists. */
export function GlassRowCard({
  children,
  rowSpacing = 16,
  padding = "16px 20px",
  radius = 12,
  className,
  style,
}: GlassRowCardProps) {
  return (
    <div
      className={["zkm-glass-row-card", className].filter(Boolean).join(" ")}
      style={{ gap: rowSpacing, padding, borderRadius: radius, ...style }}
    >
      {children}
    </div>
  )
}

export interface TitledGlassRowCardProps extends GlassRowCardProps {
  title: string
}

/** GlassRowCard with a muted caption title above it. */
export function TitledGlassRowCard({ title, children, className, ...rest }: TitledGlassRowCardProps) {
  return (
    <div className={["zkm-titled-glass-row-card", className].filter(Boolean).join(" ")}>
      <span className="zkm-titled-glass-row-card__title">{title}</span>
      <GlassRowCard {...rest}>{children}</GlassRowCard>
    </div>
  )
}

export interface CopyableLinkRowProps {
  url: string
  copied?: boolean
  onCopy: () => void
  ariaLabel?: string
  className?: string
  style?: CSSProperties
}

/** Truncated URL in a glass row — tap copies. Copy/share CTAs stay with the caller. */
export function CopyableLinkRow({
  url,
  copied = false,
  onCopy,
  ariaLabel = "Copy link",
  className,
  style,
}: CopyableLinkRowProps) {
  return (
    <button
      type="button"
      className={["zkm-btn-reset zkm-pressable", className].filter(Boolean).join(" ")}
      style={{ width: "100%", display: "block", textAlign: "inherit", ...style }}
      aria-label={ariaLabel}
      onClick={onCopy}
    >
      <GlassRowCard>
        <div className="zkm-copyable-link-row">
          <Icon name="link" size={18} color="var(--text-secondary)" />
          <span className="zkm-copyable-link-row__url">{url}</span>
          <Icon name="copy" size={16} color={copied ? "var(--accent-green)" : "#fff"} />
        </div>
      </GlassRowCard>
    </button>
  )
}
