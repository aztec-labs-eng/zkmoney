import { Icon } from "./Icon"

export interface StatusPillProps {
  label: string
  /** Leading icon; omit for a label-only pill (e.g. "Unverified"). */
  icon?: string
  /** Label color. Default white. */
  labelColor?: string
  /** Icon color. Default white. */
  iconColor?: string
  className?: string
}

/**
 * Flat status tag — `[icon] label` on translucent white, 4px radius.
 * Distinct from LiquidGlassPill (capsule, 10px label): this is the prominent
 * state indicator (Successful / Unclaimed / You owe / Unverified).
 */
export function StatusPill({ label, icon, labelColor = "#fff", iconColor = "#fff", className }: StatusPillProps) {
  return (
    <span className={["zkm-status-pill", className].filter(Boolean).join(" ")}>
      {icon && <Icon name={icon} size={14} color={iconColor} />}
      <span style={{ color: labelColor }}>{label}</span>
    </span>
  )
}

export type StatusBadgeStyle = "pending" | "awaitingClaim" | "request" | "failed" | "cancelled" | "paid"

const BADGE_COLORS: Record<StatusBadgeStyle, string> = {
  pending: "#EE9B4E",
  awaitingClaim: "#EED04E",
  request: "#EED04E",
  failed: "#FE708B",
  cancelled: "#BFC2D7",
  paid: "#56E79D",
}

const BADGE_CLOCK: Record<StatusBadgeStyle, boolean> = {
  pending: true,
  awaitingClaim: true,
  request: true,
  failed: false,
  cancelled: false,
  paid: false,
}

export interface StatusBadgeProps {
  label: string
  badgeStyle: StatusBadgeStyle
  className?: string
  variant?: "pill" | "text"
}

/** Colored status under a row amount, as a pill or plain text. */
export function StatusBadge({ label, badgeStyle, className, variant = "pill" }: StatusBadgeProps) {
  const color = BADGE_COLORS[badgeStyle]
  return (
    <span
      className={["zkm-status-badge", variant === "text" && "zkm-status-badge--text", className]
        .filter(Boolean)
        .join(" ")}
      style={{
        color,
        background: variant === "pill" ? `color-mix(in srgb, ${color} 3%, transparent)` : undefined,
      }}
    >
      <span>{label}</span>
      {variant === "pill" && BADGE_CLOCK[badgeStyle] && <Icon name="clock" size={12} />}
    </span>
  )
}
