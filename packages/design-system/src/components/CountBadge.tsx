export interface CountBadgeProps {
  count: number
  /** For screen readers, such as "3 requests". Default the bare count. */
  label?: string
}

/** A brand-gradient capsule holding a count, as the number of requests waiting. */
export function CountBadge({ count, label }: CountBadgeProps) {
  return (
    <span className="zkm-count-badge zkm-on-brand" aria-label={label}>
      {count}
    </span>
  )
}
