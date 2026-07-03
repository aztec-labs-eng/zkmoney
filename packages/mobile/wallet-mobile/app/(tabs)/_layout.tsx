import { NativeTabs } from "expo-router/unstable-native-tabs"
import React from "react"

import { AddFundsSheetNative } from "../../src/components/AddFundsSheetNative"
import { BottomSheetProvider, useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { UserProfileProvider } from "../../src/profile/useUserProfile"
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
      // Dynamically hide the entire bar during full-screen overlays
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
      <NativeTabs.Trigger name="activity">
        <NativeTabs.Trigger.Icon
          src={{
            default: require("../../assets/tabs/activity-inactive.png"),
            selected: require("../../assets/tabs/activity.png"),
          }}
        />
        <NativeTabs.Trigger.Label>Activity</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="payments">
        <NativeTabs.Trigger.Icon
          src={{
            default: require("../../assets/tabs/payments-inactive.png"),
            selected: require("../../assets/tabs/payments.png"),
          }}
        />
        <NativeTabs.Trigger.Label>Payments</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="profile">
        <NativeTabs.Trigger.Icon
          src={{
            default: require("../../assets/tabs/profile-inactive.png"),
            selected: require("../../assets/tabs/profile.png"),
          }}
        />
        <NativeTabs.Trigger.Label>Profile</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      {/* Settings stays a route for direct dev navigation (`/settings`) but is
          kept out of the bar. `hidden` removes the trigger; note hidden native
          tabs can't be navigated to, so dev `/settings` deep-nav is disabled. */}
      <NativeTabs.Trigger name="settings" hidden>
        <NativeTabs.Trigger.Label>Settings</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  )
}

export default function TabLayout() {
  return (
    <UserProfileProvider>
      <BottomSheetProvider>
        <LegacyInstallResetMount />
        <TabsNavigator />
        <AddFundsSheetNative />
      </BottomSheetProvider>
    </UserProfileProvider>
  )
}
