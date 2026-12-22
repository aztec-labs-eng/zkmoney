import type { AllowanceSnapshot } from "@obsidion/front-core/headless"
import copy from "./allowanceView.copy"

export function formatPeriod(seconds: number): string {
  if (seconds % 86_400 === 0 && seconds > 86_400) return copy.period.days(seconds / 86_400)
  if (seconds % 3_600 === 0) return copy.period.hours(seconds / 3_600)
  if (seconds % 60 === 0) return copy.period.minutes(seconds / 60)
  return copy.period.seconds(seconds)
}

export function sponsoredActionBlock(proven: boolean): string | undefined {
  return proven ? copy.doesNotRenew : undefined
}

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
