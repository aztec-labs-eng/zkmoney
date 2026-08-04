import { BADGE_EARLY_ACCESS } from "../copy"

/**
 * "EARLY ACCESS OPEN" capsule. Evergreen — there is no closed variant and no launch date to
 * count down to. The dot blinks on a slow loop.
 */
export function EarlyAccessBadge() {
  return (
    <span className="lc-badge">
      <span className="lc-badge__dot" aria-hidden="true" />
      <span className="lc-badge__label">{BADGE_EARLY_ACCESS.label}</span>
      <span className="lc-badge__state">{BADGE_EARLY_ACCESS.state}</span>
    </span>
  )
}
