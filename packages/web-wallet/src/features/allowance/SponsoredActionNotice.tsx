import { useEffect } from "react"
import { sponsoredActionBlock } from "./allowanceView"
import { useMinuteClock } from "./useMinuteClock"
import { useSponsoredAllowance } from "./useSponsoredAllowance"

/**
 * Why the sponsored action on this sheet cannot be sent, or undefined. Reads the allowance again when
 * the sheet opens, since the last batch may have spent a use.
 */
export function useSponsoredActionBlock(enabled: boolean): string | undefined {
  const { snapshot, refresh } = useSponsoredAllowance(enabled)
  useEffect(() => {
    if (enabled) refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled])
  const exhausted = snapshot.status === "ready" && snapshot.state.kind === "exhausted"
  const now = useMinuteClock(enabled && exhausted)
  return enabled ? sponsoredActionBlock(snapshot, now) : undefined
}

/** The reason beside the disabled action. Not a live region: the renewal wait changes each minute. */
export function SponsoredActionNotice({ reason }: { reason: string | undefined }) {
  if (!reason) return null
  return (
    <p className="ww-allowance-notice" data-testid="sponsored-action-blocked">
      <span aria-hidden="true">⚠ </span>
      {reason}
    </p>
  )
}
