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

  // Positioning + hide/show animation live on the SwiftUI side
  // (`TabBarShell`). The React wrapper just provides the slot the native
  // view fills; `pointerEvents="box-none"` lets touches in the empty area
  // above the pill fall through to the screen content.
  //
  // When the bar is hidden we *also* set `pointerEvents="none"` on the
  // native view itself. SwiftUI's `allowsHitTesting(false)` inside
  // `TabBarShell` makes the SwiftUI subtree non-responsive, but the Expo
  // Module's hosting `UIView` underneath can still claim touches at the
  // bottom of the screen — which surfaces as Send/Request buttons and
  // amount chips feeling unresponsive on the overlay screens.
  return (
    <View style={styles.tabBarWrapper} pointerEvents="box-none">
      <NativeTabBarView
        style={styles.tabBar}
        pointerEvents={tabBarHidden ? "none" : "auto"}
        activeTab={activeTab}
        tabs={TABS}
        isHidden={tabBarHidden}
        onTabPress={handleTabPress}
      />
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
  // Full-width slot at the bottom of the screen with enough vertical
  // height for the pill bar plus its 10pt safe-edge padding. SwiftUI
  // positions the pill within this slot — height of 100 gives the shell
  // enough room to slide the bar off-screen for the hide animation.
  tabBarWrapper: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    height: 100,
  },
  tabBar: {
    flex: 1,
  },
})
