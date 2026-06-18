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

  const showAddress = visible && flow.step === "address"
  const showPicker = visible && flow.step === "picker"
  const showAmount = visible && flow.step === "amount"
  const showDetail = visible && flow.step === "detail"

  return (
    <>
      <NativeReceiveEthAddressView
        style={[StyleSheet.absoluteFill, { zIndex: 4 }]}
        pointerEvents={showAddress ? "auto" : "none"}
        visible={showAddress}
        {...flow.addressProps}
      />

      <NativeReceiveWalletPickerView
        style={[StyleSheet.absoluteFill, { zIndex: 5 }]}
        pointerEvents={showPicker ? "auto" : "none"}
        visible={showPicker}
        {...flow.pickerProps}
      />

      <NativeReceiveEthAmountView
        style={[StyleSheet.absoluteFill, { zIndex: 5 }]}
        pointerEvents={showAmount ? "auto" : "none"}
        visible={showAmount}
        {...flow.amountProps}
      />

      <NativeReceiveDetailView
        style={[StyleSheet.absoluteFill, { zIndex: 6 }]}
        pointerEvents={showDetail ? "auto" : "none"}
        visible={showDetail}
        {...flow.detailProps}
      />
    </>
  )
}
