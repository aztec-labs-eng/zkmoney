export interface CountBadgeProps {
  count: number
  /** For screen readers, such as "3 requests". Default the bare count. */
  label?: string
  /** "sm" is the 11px capsule inside a `PillButton`, as "Filters 3". Default "md". */
  size?: "sm" | "md"
}

/** A brand-gradient capsule holding a count, as the number of requests waiting. */
export function CountBadge({ count, label, size = "md" }: CountBadgeProps) {
  return (
    <span
      className={`zkm-count-badge zkm-on-brand${size === "sm" ? " zkm-count-badge--sm" : ""}`}
      aria-label={label}
    >
      {count}
    </span>
  )
}
