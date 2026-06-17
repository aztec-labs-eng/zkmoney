import { Tabs, usePathname, useRouter } from "expo-router"
import React, { useCallback, useEffect, useMemo, useState } from "react"
import { StyleSheet } from "react-native"

import { NativeTabBarView, type TabConfig } from "../../modules/native-ui"
import { AddFundsSheetNative } from "../../src/components/AddFundsSheetNative"
import { BottomSheetProvider, useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { UserProfileProvider } from "../../src/profile/useUserProfile"

// The visible tab bar shows only Home / Send / Receive (Figma frame 1). Send &
// Receive don't navigate to a screen — they open a modal over the always-mounted
// Home. Activity / Profile / Settings stay registered routes (reached from the
// Home header icons), they're just not drawn in the bar.
//
// Icon keys map to Figma-exact SwiftUI shapes in TabBarContentView.tabIcon:
// house.fill→HomeIconShape, paperplane.fill→SendIconShape, arrow.down→ReceiveIconShape.
const BAR_TABS: TabConfig[] = [
  { name: "index", label: "Home", icon: "house.fill" },
  { name: "send", label: "Send", icon: "paperplane.fill" },
  { name: "receive", label: "Receive", icon: "arrow.down" },
]

/**
 * Floating liquid-glass tab bar, hosted by the native `NativeTabBarView`
 * (SwiftUI `TabBarContentView` — glass capsule + spring-animated sliding
 * indicator + drag-to-scrub). Mounted as an absolute overlay (not via the
 * navigator's tab-bar slot) so it floats over the full-height screen, matching
 * the design's floating pill.
 *
 * Tap routing:
 * - Home    → navigate to the Home screen.
 * - Send    → INTERIM: route to the existing contacts/send flow; the dedicated
 *             Send modal-over-home lands in a later milestone.
 * - Receive → INTERIM: open the existing Add-funds sheet; replaced by the
 *             dedicated Receive-options modal (frame 2) in a later milestone.
 *             We pin the Receive tab highlighted while its modal is open.
 */
function GlassTabBar() {
  const router = useRouter()
  const pathname = usePathname()
  const { tabBarHidden, sheetVisible, setSheetVisible } = useBottomSheet()

  // When a bar tab opens a modal instead of navigating, the navigator's focused
  // route doesn't change — so we pin the highlighted tab locally and clear it
  // when the modal closes. Only set by Receive (not by the Home "Deposit" quick
  // action, which also drives `sheetVisible`) so Deposit doesn't light up Receive.
  const [pinnedTab, setPinnedTab] = useState<string | null>(null)
  useEffect(() => {
    if (!sheetVisible && pinnedTab) setPinnedTab(null)
  }, [sheetVisible, pinnedTab])

  const activeTab = useMemo(() => {
    if (pinnedTab) return pinnedTab
    if (pathname.startsWith("/payments")) return "send"
    return "index"
  }, [pinnedTab, pathname])

  const handleTabPress = useCallback(
    (event: { nativeEvent: { tab: string } }) => {
      switch (event.nativeEvent.tab) {
        case "index":
          router.navigate("/(tabs)")
          break
        case "send":
          router.navigate("/(tabs)/payments")
          break
        case "receive":
          setPinnedTab("receive")
          setSheetVisible(true)
          break
      }
    },
    [router, setSheetVisible],
  )

  return (
    <NativeTabBarView
      style={styles.tabBar}
      // While the Receive sheet is open the bar stays visible (Receive
      // highlighted) but must not capture taps — `none` lets a tap anywhere over
      // the bar fall through to the sheet's scrim (zIndex 998) and dismiss it.
      // Otherwise `box-none` so the pill is interactive and empty areas pass
      // through to Home.
      pointerEvents={tabBarHidden || sheetVisible ? "none" : "box-none"}
      tabs={BAR_TABS}
      activeTab={activeTab}
      isHidden={tabBarHidden}
      onTabPress={handleTabPress}
    />
  )
}

function TabsNavigator() {
  return (
    <>
      {/* `tabBar={() => null}` suppresses the default react-navigation bar (and
          its content inset) so screens fill the full height under the floating
          glass bar we mount below. */}
      <Tabs tabBar={() => null} screenOptions={{ headerShown: false }}>
        <Tabs.Screen name="index" />
        <Tabs.Screen name="activity" />
        <Tabs.Screen name="payments" />
        <Tabs.Screen name="profile" />
        <Tabs.Screen name="settings" />
      </Tabs>
      <GlassTabBar />
    </>
  )
}

export default function TabLayout() {
  return (
    <UserProfileProvider>
      <BottomSheetProvider>
        <TabsNavigator />
        <AddFundsSheetNative />
      </BottomSheetProvider>
    </UserProfileProvider>
  )
}

const styles = StyleSheet.create({
  // Bottom slot the SwiftUI shell paints into; it anchors the pill to the
  // bottom-center of this frame and leaves the rest pass-through (box-none).
  // zIndex 999 keeps the bar above the Receive sheet's scrim (zIndex 998) so it
  // stays visible — with Receive highlighted — while the sheet is open (frame 2).
  tabBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 140,
    zIndex: 999,
  },
})
