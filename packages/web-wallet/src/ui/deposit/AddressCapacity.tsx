import type { ReactNode } from "react"
import type { AddressShareDecision } from "@obsidion/front-core"
import { FundingCapacityPanel } from "./FundingCapacityPanel"
import type { FundingCapacityView } from "@obsidion/wallet-features/limits/fundingCapacity"

export const CAPACITY_SHARE_WARNING: Record<"warn-zero" | "warn-unknown", string> = {
  "warn-zero":
    "No network capacity is available right now. A deposit sent to this address will wait for capacity before it is processed. The money stays at the address while it waits.",
  "warn-unknown":
    "Network capacity for this address isn't confirmed. A deposit sent to it may wait for capacity before it is processed. The money stays at the address while it waits.",
}

export function capacityShareWarning(decision: AddressShareDecision): string | undefined {
  return decision === "warn-zero" || decision === "warn-unknown"
    ? CAPACITY_SHARE_WARNING[decision]
    : undefined
}

export function AddressCapacityPanel({
  view,
  onRetry,
  detail,
  onAboutLimits,
}: {
  view: FundingCapacityView
  onRetry: () => void
  detail?: ReactNode
  onAboutLimits?: () => void
}) {
  return (
    <FundingCapacityPanel
      view={view}
      onRetry={onRetry}
      onAboutLimits={onAboutLimits}
      detail={
        detail && (
          <p className="ww-limits__note" data-testid="address-capacity-detail">
            {detail}
          </p>
        )
      }
    />
  )
}
