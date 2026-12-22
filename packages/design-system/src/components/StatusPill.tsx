import { Icon } from "./Icon"

export interface StatusPillProps {
  label: string
  icon?: string
  labelColor?: string
  iconColor?: string
  className?: string
}

export function StatusPill({
  label,
  icon,
  labelColor = "var(--ink)",
  iconColor = "var(--ink)",
  className,
}: StatusPillProps) {
  return (
    <span className={["zkm-status-pill", className].filter(Boolean).join(" ")}>
      {icon && <Icon name={icon} size={14} color={iconColor} />}
      <span style={{ color: labelColor }}>{label}</span>
    </span>
  )
}

export type StatusBadgeStyle =
  | "pending"
  | "awaitingClaim"
  | "request"
  | "failed"
  | "cancelled"
  | "paid"

const BADGE_COLORS: Record<StatusBadgeStyle, string> = {
  pending: "var(--accent-warning)",
  awaitingClaim: "var(--accent-gold)",
  request: "var(--accent-gold)",
  failed: "var(--accent-pink)",
  cancelled: "var(--text-secondary)",
  paid: "var(--accent-green)",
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
  clock?: boolean
  className?: string
}

export function StatusBadge({ label, badgeStyle, clock = true, className }: StatusBadgeProps) {
  const color = BADGE_COLORS[badgeStyle]
  return (
    <span
      className={["zkm-status-badge", className].filter(Boolean).join(" ")}
      style={{ color, background: `color-mix(in srgb, ${color} 3%, transparent)` }}
    >
      <span>{label}</span>
      {clock && BADGE_CLOCK[badgeStyle] && <Icon name="clock" size={12} />}
    </span>
  )
}
