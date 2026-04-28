import { useFaucetFlow } from "@obsidion/front-core"
import React, { useCallback } from "react"
import { Alert, StyleSheet } from "react-native"

import { NativeAddFundsSheetView } from "../../modules/native-ui"
import { useBottomSheet } from "../contexts/BottomSheetContext"

export function AddFundsSheetNative() {
  const { sheetVisible, setSheetVisible, onDepositFlowStart } = useBottomSheet()
  const { requestFaucet } = useFaucetFlow()

  const handleDismiss = useCallback(() => {
    setSheetVisible(false)
  }, [setSheetVisible])

  const handleConnectWalletTap = useCallback(() => {
    setSheetVisible(false)
    onDepositFlowStart()
  }, [setSheetVisible, onDepositFlowStart])

  const handleFaucetTap = useCallback(async () => {
    const success = await requestFaucet()
    if (success) {
      setSheetVisible(false)
      Alert.alert("Success", "USDC faucet tokens added")
    } else {
      Alert.alert("Failed", "Faucet request failed")
    }
  }, [requestFaucet, setSheetVisible])

  return (
    <NativeAddFundsSheetView
      style={[StyleSheet.absoluteFill, { zIndex: sheetVisible ? 998 : -1 }]}
      visible={sheetVisible}
      onDismiss={handleDismiss}
      onConnectWalletTap={handleConnectWalletTap}
      onFaucetTap={handleFaucetTap}
      pointerEvents={sheetVisible ? "auto" : "none"}
    />
  )
}
