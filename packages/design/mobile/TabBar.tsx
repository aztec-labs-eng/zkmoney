import { useState, type ReactNode } from "react"
import { Platform } from "react-native"
import {
  type EdgeInsets,
  SafeAreaInsetsContext,
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context"
import { Tabs, type TabsScreenItemAppearanceIOS } from "react-native-screens"
import { SafeAreaView } from "react-native-screens/experimental"
import { type } from "./tokens"
import { usePalette } from "./theme"

/** The tab icons, drawn from design-core's glyphs by `pnpm tab-icons`, under the names Icon gives them. */
const icons = {
  "home": require("./assets/tabs/home.png"),
  "wallet": require("./assets/tabs/wallet.png"),
  "chart-line-up": require("./assets/tabs/chart-line-up.png"),
  "history-clock": require("./assets/tabs/history-clock.png"),
}

export type TabIconName = keyof typeof icons

export interface TabBarItem<K extends string> {
  name: K
  icon: TabIconName
  label: string
}

/**
 * The phone shell's tab bar: the platform's own, iOS's tab bar (Liquid Glass from iOS 26) and Android's Material 3
 * navigation bar, in the brand's colors. It holds a page for each tab.
 * On Android a change to the set of tabs mounts a new bar, so every tab's page mounts again.
 */
export function TabBar<K extends string>({
  tabs,
  activeTab,
  onTabChange,
  hidden,
  children,
}: {
  tabs: readonly TabBarItem<K>[]
  activeTab: K
  /** Called when someone taps a tab, the one that is on included. */
  onTabChange(name: K): void
  /** Hides the bar, for a page with its own head. */
  hidden?: boolean
  /** The page a tab holds. On iOS, `useSafeAreaInsets()` in it counts the bar while the bar shows. */
  children(tab: K): ReactNode
}) {
  const { color } = usePalette()
  const screen = useSafeAreaInsets()
  // The bar's own record of its last selection, which a change of tab from the app builds on.
  const [provenance, setProvenance] = useState(0)
  const label = { tabBarItemTitleFontFamily: type.nav.fontFamily }
  const item: TabsScreenItemAppearanceIOS = { normal: label, selected: label }
  // iOS lays a page under the bar and gives it the bar as its safe area. From iOS 27 it keeps the bar's height there
  // while the bar is hidden, so a page under a hidden bar takes the screen's safe area. Android lays it under the bar
  // too, and only its own SafeAreaView knows the bar's height, so it stops the page above it.
  const page = (content: ReactNode) =>
    Platform.OS === "ios" ? (
      <SafeAreaProvider>
        <PageInsets screen={hidden ? screen : undefined}>{content}</PageInsets>
      </SafeAreaProvider>
    ) : (
      <SafeAreaView
        collapsable={false}
        style={{ flex: 1 }}
        edges={{ bottom: true }}
        insetType={hidden ? "system" : "all"}
      >
        <SafeAreaProvider>{content}</SafeAreaProvider>
      </SafeAreaView>
    )
  return (
    <Tabs.Host
      // react-native-screens' Android bar adds its tabs' pages once, as it mounts, so a tab added
      // later would draw no page, and before 4.31 a removed tab would stay in the bar.
      key={Platform.OS === "android" ? tabs.map((tab) => tab.name).join() : undefined}
      navStateRequest={{ selectedScreenKey: activeTab, baseProvenance: provenance }}
      onTabSelected={({ nativeEvent }) => {
        setProvenance(nativeEvent.provenance)
        if (nativeEvent.actionOrigin !== "programmatic-js")
          onTabChange(nativeEvent.selectedScreenKey as K)
      }}
      tabBarHidden={hidden}
      nativeContainerStyle={{ backgroundColor: color.canvas }}
      ios={{ tabBarTintColor: color.action }}
    >
      {tabs.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          screenKey={tab.name}
          title={tab.label}
          style={{ backgroundColor: color.canvas }}
          ios={{
            icon: { type: "imageSource", imageSource: icons[tab.icon], renderingMode: "template" },
            standardAppearance: {
              tabBarBackgroundColor: color.tile,
              stacked: item,
              inline: item,
              compactInline: item,
            },
            overrideScrollViewContentInsetAdjustmentBehavior: false,
          }}
          android={{
            icon: { type: "imageSource", imageSource: icons[tab.icon] },
            standardAppearance: {
              tabBarBackgroundColor: color.tile,
              tabBarItemLabelVisibilityMode: "labeled",
              tabBarItemActiveIndicatorColor: color.action,
              tabBarItemTitleFontFamily: type.nav.fontFamily,
              normal: {
                tabBarItemIconColor: color.textSecondary,
                tabBarItemTitleFontColor: color.textSecondary,
              },
              selected: {
                tabBarItemIconColor: color.white,
                tabBarItemTitleFontColor: color.textPrimary,
              },
            },
          }}
        >
          {page(children(tab.name))}
        </Tabs.Screen>
      ))}
    </Tabs.Host>
  )
}

/** A tab's page on iOS: its tab's safe area, which counts the bar, or `screen`'s in its place. */
function PageInsets({ screen, children }: { screen?: EdgeInsets; children: ReactNode }) {
  const tab = useSafeAreaInsets()
  return (
    <SafeAreaInsetsContext.Provider value={screen ?? tab}>
      {children}
    </SafeAreaInsetsContext.Provider>
  )
}
