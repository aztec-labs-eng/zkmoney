import { NativeTabs } from "expo-router/unstable-native-tabs"
import React from "react"

import { AddFundsSheetNative } from "../../src/components/AddFundsSheetNative"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"

// The native tab bar shows three tabs — Home / Send / Receive — each navigating
// to a real screen (Figma frame 1). Send routes to the existing "New payment"
// landing (`payments`); Receive to the new "Receive money" page (`receive`).
// (`NativeTabs` renders the iOS liquid-glass bar natively on iOS 26+.)
//
// Activity / Profile / Settings are NOT tabs: they're stack screens pushed over
// the tabs (reached from the Home header icons), registered in the root
// `app/_layout.tsx` Stack. NativeTabs can't host hidden-but-navigable tabs — a
// `hidden` trigger throws when navigated to — so they must live outside this
// group. The `UserProfileProvider` / `BottomSheetProvider` were lifted to the
// root layout for the same reason (those screens read them too).
//
// Tab icons are Figma-exact PNGs in `assets/tabs/` (active + `-inactive`).
function TabsNavigator() {
  const { tabBarHidden } = useBottomSheet()
  return (
    <NativeTabs
      // Dynamically hide the whole bar while a tab screen presents a
      // full-screen overlay over itself (contact detail, amount flow, …).
      hidden={tabBarHidden}
      minimizeBehavior="never"
      labelStyle={{
        default: { color: "rgba(253, 253, 253, 0.8)" },
        selected: { color: "#FDFDFD" },
      }}
    >
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Icon
          src={{
            default: require("../../assets/tabs/home-inactive.png"),
            selected: require("../../assets/tabs/home.png"),
          }}
        />
        <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="payments">
        <NativeTabs.Trigger.Icon
          src={{
            default: require("../../assets/tabs/send-inactive.png"),
            selected: require("../../assets/tabs/send.png"),
          }}
        />
        <NativeTabs.Trigger.Label>Send</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="receive">
        <NativeTabs.Trigger.Icon
          src={{
            default: require("../../assets/tabs/receive-inactive.png"),
            selected: require("../../assets/tabs/receive.png"),
          }}
        />
        <NativeTabs.Trigger.Label>Receive</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  )
}

export default function TabLayout() {
  return (
    <>
      <TabsNavigator />
      {/* Receive-options sheet for the Home "Deposit" quick-action. The
          BottomSheetProvider it reads lives in the root layout. */}
      <AddFundsSheetNative />
    </>
  )
}
