export interface CountBadgeProps {
  count: number
  label?: string
  size?: "sm" | "md"
  tone?: "brand" | "neutral"
  text?: string
}

export function CountBadge({ count, label, size = "md", tone = "brand", text }: CountBadgeProps) {
  return (
    <span
      className={`zkm-count-badge${
        tone === "neutral" ? " zkm-count-badge--neutral" : " zkm-on-brand"
      }${size === "sm" ? " zkm-count-badge--sm" : ""}`}
      aria-label={label}
    >
      {text ?? count}
    </span>
  )
}
