import type { BottomTabBarProps } from "@react-navigation/bottom-tabs"
import { Tabs } from "expo-router"
import React, { useCallback } from "react"
import { StyleSheet, View } from "react-native"

import { BottomSheetProvider, useBottomSheet } from "../../src/contexts/BottomSheetContext"
import {
  NativeTabBarView,
  NativeAddFundsSheetView,
  type TabConfig,
} from "../../modules/native-ui"
import { useFaucetFlow } from "@obsidion/front-core"
import { Alert } from "react-native"

const TABS: TabConfig[] = [
  { name: "index", label: "Home", icon: "house.fill" },
  { name: "activity", label: "Activity", icon: "clock.fill" },
  { name: "payments", label: "Payments", icon: "arrow.up.arrow.down" },
  { name: "profile", label: "Profile", icon: "person.crop.circle.fill" },
]

function NativeTabBar({ state, navigation }: BottomTabBarProps) {
  const activeTab = state.routes[state.index]?.name ?? "index"
  const { tabBarHidden } = useBottomSheet()

  const handleTabPress = useCallback(
    (event: { nativeEvent: { tab: string } }) => {
      const tabName = event.nativeEvent.tab
      navigation.navigate(tabName)
    },
    [navigation],
  )

  if (tabBarHidden) return null

  return (
    <View style={styles.tabBarWrapper}>
      <NativeTabBarView style={styles.tabBar} activeTab={activeTab} tabs={TABS} onTabPress={handleTabPress} />
    </View>
  )
}

function AddFundsSheetNative() {
  const { sheetVisible, setSheetVisible, onDepositFlowStart } = useBottomSheet()
  const { requestFaucet, isFauceting } = useFaucetFlow()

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

export default function TabLayout() {
  return (
    <BottomSheetProvider>
      <Tabs screenOptions={{ headerShown: false }} tabBar={(props) => <NativeTabBar {...props} />}>
        <Tabs.Screen name="index" />
        <Tabs.Screen name="activity" />
        <Tabs.Screen name="payments" />
        <Tabs.Screen name="profile" />
        {/* Settings retained as a route file for direct dev navigation (`/settings`),
            but no longer surfaced in the bottom bar. */}
        <Tabs.Screen name="settings" options={{ href: null }} />
      </Tabs>
      <AddFundsSheetNative />
    </BottomSheetProvider>
  )
}

const styles = StyleSheet.create({
  tabBarWrapper: {
    position: "absolute",
    bottom: 10,
    left: 0,
    right: 0,
    alignItems: "center",
  },
  tabBar: {
    width: 340,
    height: 63,
  },
})
