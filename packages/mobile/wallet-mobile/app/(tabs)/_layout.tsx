import { Icon, Label, NativeTabs } from "expo-router/unstable-native-tabs"
import React from "react"

import { AddFundsSheetNative } from "../../src/components/AddFundsSheetNative"
import { BottomSheetProvider } from "../../src/contexts/BottomSheetContext"
import { UserProfileProvider } from "../../src/profile/useUserProfile"

// The bottom bar is the real iOS system tab bar, rendered by `expo-router`'s
// `NativeTabs` (a `UITabBarController` under the hood). The OS owns selection,
// the Liquid Glass appearance on iOS 26, and the minimize-on-scroll behavior —
// there is no custom SwiftUI pill any more (the `NativeTabBar` Expo view /
// `TabBarShell` / `TabBarContentView` in `modules/native-ui` are now unused).
//
// SDK 54 note: `NativeTabs` (and `Icon`/`Label`) are imported as standalone
// components. The dynamic `hidden`-tab-bar prop and the `NativeTabs.Trigger.*`
// namespaced sub-components only land in SDK 55.
//
// KNOWN TRADE-OFF: the app hides the tab bar during full-screen overlays
// (payment confirm, withdraw, profile sheets) via
// `useBottomSheet().setTabBarHidden`. On SDK 54 `NativeTabs` has no dynamic
// `hidden` prop, so those calls no-op against this native bar and it stays
// visible over the overlays. The genuinely-native fix is to present those
// flows as modal routes (`presentation: "modal" | "fullScreenModal"`) so they
// cover the tab bar — a follow-up. `BottomSheetProvider` is kept mounted so the
// existing `setTabBarHidden` calls remain valid no-ops.
export default function TabLayout() {
  return (
    <UserProfileProvider>
      <BottomSheetProvider>
        <NativeTabs
          minimizeBehavior="onScrollDown"
          // Figma (node 3405-18437): active icon + label at full opacity,
          // inactive at 0.8. `NativeTabs` has no per-state opacity prop, so:
          //  - Icons bake the opacity into the asset — a 0.8-opacity
          //    `*-inactive.png` for `default`, the full-opacity PNG for
          //    `selected` (see each `<Icon src={{ default, selected }}>`).
          //    `iconColor` is pinned full white so iOS keeps them white (not
          //    the system gray) whether it renders the image as template or
          //    original — the faintness comes from the asset's own alpha.
          //  - Labels expose only `color`, so the inactive 0.8 is the
          //    equivalent rgba(...) white (no opacity prop exists for labels).
          iconColor={{ default: "#FDFDFD", selected: "#FDFDFD" }}
          labelStyle={{
            default: { color: "rgba(253, 253, 253, 0.8)" },
            selected: { color: "#FDFDFD" },
          }}
        >
          <NativeTabs.Trigger name="index">
            <Icon
              src={{
                default: require("../../assets/tabs/home-inactive.png"),
                selected: require("../../assets/tabs/home.png"),
              }}
            />
            <Label>Home</Label>
          </NativeTabs.Trigger>
          <NativeTabs.Trigger name="activity">
            <Icon
              src={{
                default: require("../../assets/tabs/activity-inactive.png"),
                selected: require("../../assets/tabs/activity.png"),
              }}
            />
            <Label>Activity</Label>
          </NativeTabs.Trigger>
          <NativeTabs.Trigger name="payments">
            <Icon
              src={{
                default: require("../../assets/tabs/payments-inactive.png"),
                selected: require("../../assets/tabs/payments.png"),
              }}
            />
            <Label>Payments</Label>
          </NativeTabs.Trigger>
          <NativeTabs.Trigger name="profile">
            <Icon
              src={{
                default: require("../../assets/tabs/profile-inactive.png"),
                selected: require("../../assets/tabs/profile.png"),
              }}
            />
            <Label>Profile</Label>
          </NativeTabs.Trigger>
          {/* Settings stays a route for direct dev navigation (`/settings`)
              but is kept out of the bar. `hidden` removes the trigger from the
              bar; note hidden native tabs can't be navigated to, so dev
              `/settings` deep-nav is disabled. */}
          <NativeTabs.Trigger name="settings" hidden>
            <Label>Settings</Label>
          </NativeTabs.Trigger>
        </NativeTabs>
        <AddFundsSheetNative />
      </BottomSheetProvider>
    </UserProfileProvider>
  )
}
