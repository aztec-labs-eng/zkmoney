import React, { useCallback } from "react"
import { Linking, StyleSheet } from "react-native"

import { NativeAddFundsSheetView } from "../../modules/native-ui"
import { FAUCET_URL } from "../config"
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

  const handleFaucetTap = useCallback(() => {
    setSheetVisible(false)
    Linking.openURL(FAUCET_URL).catch((err) => console.warn("[faucet] open failed", err))
  }, [setSheetVisible])

  return (
    <NativeAddFundsSheetView
      style={[StyleSheet.absoluteFill, { zIndex: sheetVisible ? 998 : -1 }]}
      visible={sheetVisible}
      showFaucet={!!FAUCET_URL}
      onDismiss={handleDismiss}
      onConnectWalletTap={handleConnectWalletTap}
      onFaucetTap={handleFaucetTap}
      pointerEvents={sheetVisible ? "auto" : "none"}
    />
  )
}
