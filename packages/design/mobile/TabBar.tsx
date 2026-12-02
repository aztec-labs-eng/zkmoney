import { useState, type ReactNode } from "react"
import { Platform } from "react-native"
import { SafeAreaProvider } from "react-native-safe-area-context"
import { Tabs, type TabsScreenItemAppearanceIOS } from "react-native-screens"
import { SafeAreaView } from "react-native-screens/experimental"
import { liquidGlass } from "./Glass"
import { type } from "./tokens"
import { usePalette } from "./theme"

/** The tab icons, drawn from design-core's glyphs by `pnpm tab-icons`, under the names Icon gives them. */
const icons = {
  "wallet": require("./assets/tabs/wallet.png"),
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
  /** The page a tab holds. In it, `useSafeAreaInsets()` counts the bar. */
  children(tab: K): ReactNode
}) {
  const { color } = usePalette()
  // The bar's own record of its last selection, which a change of tab from the app builds on.
  const [provenance, setProvenance] = useState(0)
  const label = { tabBarItemTitleFontFamily: type.nav.fontFamily }
  const item: TabsScreenItemAppearanceIOS = { normal: label, selected: label }
  // iOS lays a page under the bar and gives it the bar as its safe area. Android lays it under the bar too, and
  // only its own SafeAreaView knows the bar's height, so it stops the page above it.
  const page = (content: ReactNode) =>
    Platform.OS === "ios" ? (
      <SafeAreaProvider>{content}</SafeAreaProvider>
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
              // From iOS 26 the bar is the system's Liquid Glass, which a color would cover.
              tabBarBackgroundColor: liquidGlass ? undefined : color.tile,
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
