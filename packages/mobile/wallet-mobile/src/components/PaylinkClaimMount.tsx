import React from "react"
import { ClaimPaylinkNative } from "./ClaimPaylinkNative"
import { usePaylinkClaim } from "../contexts/PaylinkClaimContext"
import { usePaylinkDeeplink } from "../hooks/usePaylinkDeeplink"

/**
 * Global mount for the paylink-claim sheet. Lives at the root (over every tab)
 * so a deeplinked link surfaces the Accept/Decline sheet over Home — not just
 * inside the Send tab where the overlay used to live. Reads open/close intent
 * from `PaylinkClaimContext` and subscribes to inbound paylink deeplinks.
 *
 * The native view is always mounted (it's `StyleSheet.absoluteFill` with
 * `pointerEvents` gated by `visible`), matching the existing `AppKitModal` /
 * `BootOverlay` root-overlay pattern.
 */
export function PaylinkClaimMount() {
  const { visible, initialUrl, counterparty, openClaim, close } = usePaylinkClaim()
  usePaylinkDeeplink(openClaim)

  return (
    <ClaimPaylinkNative
      visible={visible}
      initialUrl={initialUrl}
      counterparty={counterparty}
      onBack={close}
      onDone={close}
    />
  )
}
