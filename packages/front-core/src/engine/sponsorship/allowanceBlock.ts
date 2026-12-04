import { allowanceBlocksSponsoredAction } from "../../core/sponsorship/allowanceState"
import type { AllowanceSnapshot } from "../../core/sponsorship/allowanceStore"

/**
 * Whether the allowance proves a sponsored action cannot be sent. Only a fresh stored zero on a rail
 * that never renews proves it. A zero that may renew, a failed read or re-read, or a read being
 * replaced proves nothing: the chain decides.
 */
export function allowanceProvesBlock(snapshot: AllowanceSnapshot): boolean {
  return (
    snapshot.status === "ready" &&
    !snapshot.refreshing &&
    snapshot.error === undefined &&
    allowanceBlocksSponsoredAction(snapshot.state)
  )
}
