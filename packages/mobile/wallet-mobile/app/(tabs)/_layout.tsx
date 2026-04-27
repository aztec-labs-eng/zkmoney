import type { BottomTabBarProps } from "@react-navigation/bottom-tabs"
import { Tabs } from "expo-router"
import React, { useCallback } from "react"
import { StyleSheet, View } from "react-native"

import { AddFundsSheetNative } from "../../src/components/AddFundsSheetNative"
import { BottomSheetProvider, useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { NativeTabBarView, type TabConfig } from "../../modules/native-ui"
import { UserProfileProvider } from "../../src/profile/useUserProfile"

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

export default function TabLayout() {
  return (
    <UserProfileProvider>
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
    </UserProfileProvider>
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
