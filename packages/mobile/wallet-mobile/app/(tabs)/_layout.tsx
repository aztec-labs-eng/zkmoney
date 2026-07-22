import { NativeTabs } from "expo-router/unstable-native-tabs"
import React from "react"

import { AddFundsSheetNative } from "../../src/components/AddFundsSheetNative"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { useLegacyInstallReset } from "../../src/hooks/useLegacyInstallReset"

/** Render-less mount for the launch-time legacy-install reset (runs once per account). */
function LegacyInstallResetMount() {
  useLegacyInstallReset()
  return null
}

function TabsNavigator() {
  const { tabBarHidden } = useBottomSheet()
  return (
    <NativeTabs
      // Dynamically hide the whole bar while a tab screen presents a
      // full-screen overlay over itself (contact detail, amount flow, …).
      hidden={tabBarHidden}
      minimizeBehavior="never"
      // The iOS 26 liquid-glass bar material follows the trait collection, not
      // this prop — the app is pinned dark app-wide (UIUserInterfaceStyle=Dark)
      // so the bar stays dark in light mode. Blur set to match for iOS < 26.
      blurEffect="systemChromeMaterialDark"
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
      <NativeTabs.Trigger name="activity">
        <NativeTabs.Trigger.Icon
          src={{
            default: require("../../assets/tabs/activity-inactive.png"),
            selected: require("../../assets/tabs/activity.png"),
          }}
        />
        <NativeTabs.Trigger.Label>Activity</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  )
}

export default function TabLayout() {
  return (
    <>
      <LegacyInstallResetMount />
      <TabsNavigator />
      {/* Receive-options sheet for the Home "Deposit" quick-action. The
          BottomSheetProvider it reads lives in the root layout. */}
      <AddFundsSheetNative />
    </>
  )
}
