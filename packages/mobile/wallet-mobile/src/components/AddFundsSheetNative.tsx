import { useRouter } from "expo-router"
import React, { useCallback } from "react"
import { StyleSheet } from "react-native"

import { NativeAddFundsSheetView } from "../../modules/native-ui"
import { useBottomSheet } from "../contexts/BottomSheetContext"

/**
 * Host for the frame-2 "Receive funds" options sheet (legacy module name
 * `NativeAddFundsSheet`). Three rows:
 * - From a zk.money user → lands on the Contacts screen (Payments route via
 *   `openContacts`) → contact chat → request; back-out returns to Home.
 * - From an Ethereum address → the onchain deposit flow.
 * - Via payment link → the paylink-create flow (Payments route + `openPaylink`).
 */
export function AddFundsSheetNative() {
  const { sheetVisible, setSheetVisible, onDepositFlowStart } = useBottomSheet()
  const router = useRouter()

  const handleDismiss = useCallback(() => {
    setSheetVisible(false)
  }, [setSheetVisible])

  const handleSelectZkUser = useCallback(() => {
    setSheetVisible(false)
    // Land directly on the Contacts screen (frame 3); payments.tsx treats this
    // as a receive-entry so back-out returns to Home.
    router.navigate({ pathname: "/(tabs)/payments", params: { openContacts: "1" } })
  }, [setSheetVisible, router])

  const handleConnectWalletTap = useCallback(() => {
    setSheetVisible(false)
    onDepositFlowStart()
  }, [setSheetVisible, onDepositFlowStart])

  const handleSelectPaymentLink = useCallback(() => {
    setSheetVisible(false)
    router.navigate({ pathname: "/(tabs)/payments", params: { openPaylink: "1" } })
  }, [setSheetVisible, router])

  return (
    <NativeAddFundsSheetView
      style={[StyleSheet.absoluteFill, { zIndex: sheetVisible ? 998 : -1 }]}
      visible={sheetVisible}
      onDismiss={handleDismiss}
      onSelectZkUser={handleSelectZkUser}
      onConnectWalletTap={handleConnectWalletTap}
      onSelectPaymentLink={handleSelectPaymentLink}
      pointerEvents={sheetVisible ? "auto" : "none"}
    />
  )
}
