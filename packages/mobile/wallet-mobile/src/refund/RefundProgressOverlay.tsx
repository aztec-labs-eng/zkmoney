/**
 * RefundProgressOverlay — the per-tab native surface for a creator paylink
 * refund. Reads `useRefundFlow()` and drives `NativeSendFundsLinkView`:
 *   - `confirm` → the `refund-confirm` step (a confirmation sheet showing the
 *     amount; Confirm → `confirmRefund`, close → `cancelConfirm`);
 *   - everything else in flight → the `refunding` proving render.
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
  const { step, provingStage, provingElapsed, refundAmount, confirmRefund, cancelConfirm, requestCancel } =
    useRefundFlow()
  const visible = step !== "idle"

  return (
    <NativeSendFundsLinkView
      style={[StyleSheet.absoluteFill, { zIndex: 200 }]}
      pointerEvents={visible ? "auto" : "none"}
      visible={visible}
      step={step === "confirm" ? "refund-confirm" : "refunding"}
      amount={refundAmount}
      provingStage={provingStage}
      provingElapsed={provingElapsed}
      paylinkUrl=""
      createdTimestamp=""
      errorMessage=""
      onConfirmRefund={confirmRefund}
      onBack={cancelConfirm}
      onRefundCancel={requestCancel}
    />
  )
}
