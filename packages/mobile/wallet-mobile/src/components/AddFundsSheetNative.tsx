import React, { useCallback } from "react"
import { StyleSheet } from "react-native"

import { NativeAddFundsSheetView } from "../../modules/native-ui"
import { useBottomSheet } from "../contexts/BottomSheetContext"

export function AddFundsSheetNative() {
  const { sheetVisible, setSheetVisible, onDepositFlowStart } = useBottomSheet()

  const handleDismiss = useCallback(() => {
    setSheetVisible(false)
  }, [setSheetVisible])

  const handleConnectWalletTap = useCallback(() => {
    setSheetVisible(false)
    onDepositFlowStart()
  }, [setSheetVisible, onDepositFlowStart])

  return (
    <NativeAddFundsSheetView
      style={[StyleSheet.absoluteFill, { zIndex: sheetVisible ? 998 : -1 }]}
      visible={sheetVisible}
      onDismiss={handleDismiss}
      onConnectWalletTap={handleConnectWalletTap}
      pointerEvents={sheetVisible ? "auto" : "none"}
    />
  )
}
