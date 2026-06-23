/**
 * RefundProgressOverlay — the per-tab native progress surface for a creator
 * paylink refund. Reads `useRefundFlow()` and drives `NativeSendFundsLinkView`
 * in refund-only mode (`step="refunding"`).
 *
 * Visibility is gated purely on `step !== "idle"` — independent of any tab's
 * `selectedTx` — so the overlay survives a tab switch mid-prove: whichever tab
 * is focused renders it from the single shared provider state.
 *
 * The indeterminate fallback (empty `provingStage` → no stage label) is handled
 * by the SwiftUI `refundingView`; no extra render logic is needed here.
 */

import React from "react"
import { StyleSheet } from "react-native"
import { NativeSendFundsLinkView } from "../../modules/native-ui"
import { useRefundFlow } from "./useRefundFlow"

export function RefundProgressOverlay() {
  const { step, provingStage, provingElapsed, requestCancel } = useRefundFlow()
  const visible = step !== "idle"

  return (
    <NativeSendFundsLinkView
      style={[StyleSheet.absoluteFill, { zIndex: 200 }]}
      pointerEvents={visible ? "auto" : "none"}
      visible={visible}
      step="refunding"
      amount=""
      provingStage={provingStage}
      provingElapsed={provingElapsed}
      paylinkUrl=""
      createdTimestamp=""
      errorMessage=""
      onRefundCancel={requestCancel}
    />
  )
}
