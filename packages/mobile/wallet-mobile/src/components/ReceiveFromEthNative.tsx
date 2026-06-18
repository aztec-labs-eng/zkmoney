import React from "react"
import { StyleSheet } from "react-native"
import {
  NativeReceiveEthAddressView,
  NativeReceiveWalletPickerView,
  NativeReceiveEthAmountView,
  NativeReceiveDetailView,
} from "../../modules/native-ui"
import { useReceiveFromEth } from "../hooks/useReceiveFromEth"

interface ReceiveFromEthNativeProps {
  visible: boolean
  /** Current wallet tag — used to derive the one-time stealth address. */
  userTag: string
  /** Dismiss the whole flow (back to the Receive page). */
  onClose: () => void
  /** Fired when a deposit reaches `done` (optional balance refresh). */
  onDepositComplete?: () => void
}

/**
 * Self-contained host for the "Receive from an Ethereum address" flow. Mounts
 * the four native screens (one-time address → wallet picker → amount → detail)
 * as absoluteFill overlays gated by the `useReceiveFromEth` step machine, and
 * exposes a simple `visible` / `onClose` surface to the Receive page (mirrors
 * `SendFundsLinkNative` / `ClaimPaylinkNative`).
 */
export function ReceiveFromEthNative({
  visible,
  userTag,
  onClose,
  onDepositComplete,
}: ReceiveFromEthNativeProps) {
  const flow = useReceiveFromEth({ userTag, visible, onClose, onDepositComplete })

  // Push-navigation stack: each screen stays mounted *in place* (offset 0, its
  // own opaque background up) underneath the ones above it, ordered by zIndex.
  // Going forward slides the new screen in over the current one; going back pops
  // the top screen off (it slides out to the right) and reveals the previous
  // screen already sitting there. Keeping the lower screens visible is what
  // closes the gap where the Receive page used to flash through between a
  // screen's slide-out and the next screen's slide-in.
  const STACK: Array<typeof flow.step> = ["address", "picker", "amount", "detail"]
  const depth = STACK.indexOf(flow.step)
  const showAddress = visible && depth >= 0
  const showPicker = visible && depth >= 1
  const showAmount = visible && depth >= 2
  const showDetail = visible && depth >= 3

  // Only the top-most (current) screen is interactive — AND only while the flow
  // is open. When the flow is closed (`visible` false) every overlay must be
  // inert (`pointerEvents="none"`): these are absoluteFill layers sitting on top
  // of the Receive page, so a stray "auto" here (e.g. the default "address"
  // step) would swallow every touch and freeze the Receive / New-payment page.
  return (
    <>
      <NativeReceiveEthAddressView
        style={[StyleSheet.absoluteFill, { zIndex: 4 }]}
        pointerEvents={visible && flow.step === "address" ? "auto" : "none"}
        visible={showAddress}
        {...flow.addressProps}
      />

      <NativeReceiveWalletPickerView
        style={[StyleSheet.absoluteFill, { zIndex: 5 }]}
        pointerEvents={visible && flow.step === "picker" ? "auto" : "none"}
        visible={showPicker}
        {...flow.pickerProps}
      />

      <NativeReceiveEthAmountView
        style={[StyleSheet.absoluteFill, { zIndex: 6 }]}
        pointerEvents={visible && flow.step === "amount" ? "auto" : "none"}
        visible={showAmount}
        {...flow.amountProps}
      />

      <NativeReceiveDetailView
        style={[StyleSheet.absoluteFill, { zIndex: 7 }]}
        pointerEvents={visible && flow.step === "detail" ? "auto" : "none"}
        visible={showDetail}
        {...flow.detailProps}
      />
    </>
  )
}
