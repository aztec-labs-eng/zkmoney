export interface CountBadgeProps {
  count: number
  /** For screen readers, such as "3 requests". Default the bare count. */
  label?: string
  /** "sm" is the 16px pill inside a `PillButton`, as "Filters 3". Default "md", 20px. */
  size?: "sm" | "md"
  /** "neutral" is the quiet glass capsule beside a group label, as "Received 2". Default "brand". */
  tone?: "brand" | "neutral"
}

/** A flat indigo pill holding a count, as the number of requests waiting (Figma 2841:7527). */
export function CountBadge({ count, label, size = "md", tone = "brand" }: CountBadgeProps) {
  return (
    <span
      className={`zkm-count-badge${
        tone === "neutral" ? " zkm-count-badge--neutral" : " zkm-on-brand"
      }${size === "sm" ? " zkm-count-badge--sm" : ""}`}
      aria-label={label}
    >
      {count}
    </span>
  )
}
