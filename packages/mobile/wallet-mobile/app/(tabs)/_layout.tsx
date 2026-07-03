import { NativeTabs } from "expo-router/unstable-native-tabs"
import React from "react"
import { Platform } from "react-native"

import { AddFundsSheetNative } from "../../src/components/AddFundsSheetNative"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"

// Android renders a Material BottomNavigationView (no liquid glass), which defaults to
// Material's light theme attrs — pin it to the app's dark palette. A translucent white
// active-indicator pill stands in for the iOS glass pill. Gated to Android so the iOS
// system bar keeps its native appearance.
const androidBarProps =
  Platform.OS === "android"
    ? ({
        backgroundColor: "#181818",
        iconColor: { default: "rgba(253, 253, 253, 0.8)", selected: "#FDFDFD" },
        indicatorColor: "rgba(255, 255, 255, 0.12)",
        rippleColor: "rgba(255, 255, 255, 0.15)",
        labelVisibilityMode: "labeled",
      } as const)
    : {}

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
      {...androidBarProps}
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
