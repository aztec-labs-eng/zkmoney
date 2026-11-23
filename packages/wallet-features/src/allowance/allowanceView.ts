// hermes-check: skipped until S9 -- ZKM-2271
/** What the wallet says about the account's sponsored-transaction allowance. */
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import { allowanceBlocksSponsoredAction } from "@obsidion/front-core/headless"
import type { AllowanceSnapshot } from "@obsidion/front-core/headless"
import copy from "./allowanceView.copy"

/** A refill period as a plain duration: "24 hours", "7 days". */
export function formatPeriod(seconds: number): string {
  if (seconds % 86_400 === 0 && seconds > 86_400) return copy.period.days(seconds / 86_400)
  if (seconds % 3_600 === 0) return copy.period.hours(seconds / 3_600)
  if (seconds % 60 === 0) return copy.period.minutes(seconds / 60)
  return copy.period.seconds(seconds)
}

/**
 * Why a sponsored action cannot be sent, when the allowance proves it; undefined otherwise. Only a
 * fresh stored zero on a rail that never renews proves it. A zero that may renew, a failed read or
 * re-read, or a read being replaced blocks nothing: the chain decides.
 */
export function sponsoredActionBlock(snapshot: AllowanceSnapshot): string | undefined {
  if (
    snapshot.status !== "ready" ||
    snapshot.refreshing ||
    snapshot.error !== undefined ||
    !allowanceBlocksSponsoredAction(snapshot.state)
  )
    return undefined
  return copy.doesNotRenew
}

/** The Settings row's value: "42 left", or what stands in for a count. */
export function allowanceRowValue(snapshot: AllowanceSnapshot): string {
  if (snapshot.status === "unavailable") return copy.row.unavailable
  if (snapshot.status !== "ready") return copy.row.checking
  const { state } = snapshot
  switch (state.kind) {
    case "not-subscribed":
      return copy.row.notStarted
    case "available":
      return copy.row.left(state.available)
    case "renewal-unknown":
      return copy.row.unknown
    case "does-not-renew":
      return copy.row.left(0)
  }
}
