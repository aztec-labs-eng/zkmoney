import React from "react"
import { StyleSheet } from "react-native"
import { NativeReceiveMoneyLinkView } from "../../modules/native-ui"
import { FORCE_TEST_EXPIRY_OPTION } from "../config"
import { useReceiveMoneyLink } from "../hooks/useReceiveMoneyLink"

interface ReceiveMoneyLinkNativeProps {
  visible: boolean
  /** Raw registered tag ("" when unregistered — the mint is blocked). */
  userTag: string
  /** Requester's L2 address, embedded in the link. */
  requesterAddress?: string
  /** Dismiss the whole flow (back to the Receive page). */
  onClose: () => void
}

/**
 * Self-contained host for the "Request money by paylink" flow (the requester-side
 * payment-link redesign). Mounts the single native screen — which switches
 * internally between the create form and the QR/share result — as an
 * absoluteFill overlay gated by the `useReceiveMoneyLink` step machine, and
 * exposes a simple `visible` / `onClose` surface to the Receive page (mirrors
 * `ReceiveFromEthNative` / `SendFundsLinkNative`).
 */
export function ReceiveMoneyLinkNative({
  visible,
  userTag,
  requesterAddress,
  onClose,
}: ReceiveMoneyLinkNativeProps) {
  const flow = useReceiveMoneyLink({ userTag, requesterAddress, visible, onClose })

  // absoluteFill overlay on the Receive page: when closed it MUST be
  // `pointerEvents="none"` so a stray "auto" doesn't swallow touches and freeze
  // the Receive / New-payment page underneath (see ReceiveFromEthNative).
  return (
    <NativeReceiveMoneyLinkView
      style={[StyleSheet.absoluteFill, { zIndex: 4 }]}
      pointerEvents={visible ? "auto" : "none"}
      visible={visible}
      showTestExpiryOption={__DEV__ || FORCE_TEST_EXPIRY_OPTION}
      {...flow.props}
    />
  )
}
