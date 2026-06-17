import { useRouter } from "expo-router"
import React, { useCallback } from "react"
import { StyleSheet } from "react-native"

import { NativeAddFundsSheetView } from "../../modules/native-ui"
import { useBottomSheet } from "../contexts/BottomSheetContext"

/**
 * Host for the frame-2 "Receive funds" options sheet (legacy module name
 * `NativeAddFundsSheet`). Three rows:
 * - From a zk.money user → the contacts/request flow (interim: the Payments
 *   route; M4 hosts this from Home).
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
    router.navigate("/(tabs)/payments")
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
