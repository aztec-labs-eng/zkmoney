import { Icon } from "./Icon"

export interface StatusPillProps {
  label: string
  icon?: string
  labelColor?: string
  iconColor?: string
  className?: string
}

export function StatusPill({ label, icon, labelColor = "#fff", iconColor = "#fff", className }: StatusPillProps) {
  return (
    <span className={["zkm-status-pill", className].filter(Boolean).join(" ")}>
      {icon && <Icon name={icon} size={14} color={iconColor} />}
      <span style={{ color: labelColor }}>{label}</span>
    </span>
  )
}

export type StatusBadgeStyle = "pending" | "awaitingClaim" | "request" | "failed" | "cancelled" | "replaced"

const BADGE_COLORS: Record<StatusBadgeStyle, string> = {
  pending: "#EE9B4E",
  awaitingClaim: "#EED04E",
  request: "#EED04E",
  failed: "#FE708B",
  cancelled: "#BFC2D7",
  replaced: "#BFC2D7",
}

const BADGE_CLOCK: Record<StatusBadgeStyle, boolean> = {
  pending: true,
  awaitingClaim: true,
  request: true,
  failed: false,
  cancelled: false,
  replaced: false,
}

export interface StatusBadgeProps {
  label: string
  badgeStyle: StatusBadgeStyle
  className?: string
}

export function StatusBadge({ label, badgeStyle, className }: StatusBadgeProps) {
  const color = BADGE_COLORS[badgeStyle]
  return (
    <span
      className={["zkm-status-badge", className].filter(Boolean).join(" ")}
      style={{ color, background: `color-mix(in srgb, ${color} 3%, transparent)` }}
    >
      <span>{label}</span>
      {BADGE_CLOCK[badgeStyle] && <Icon name="clock" size={12} />}
    </span>
  )
}
