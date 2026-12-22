import { allowanceBlocksSponsoredAction } from "../../core/sponsorship/allowanceState"
import type { AllowanceSnapshot } from "../../core/sponsorship/allowanceStore"

export function allowanceProvesBlock(snapshot: AllowanceSnapshot): boolean {
  return (
    snapshot.status === "ready" &&
    !snapshot.refreshing &&
    snapshot.error === undefined &&
    allowanceBlocksSponsoredAction(snapshot.state)
  )
}
