import { Pressable, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { layout, radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface TabBarItem<K extends string> {
  name: K
  icon: IconName
  label: string
}

/** How far the tab bar floats over the foot of the screen, the safe area included. */
function useBottom() {
  return Math.max(useSafeAreaInsets().bottom, space[24])
}

/** The tab bar's height, the space under it included. */
export function useTabBarHeight() {
  return size.tabBar + useBottom()
}

/** The phone shell's tab bar: a capsule floating at the foot of the screen. The tab that is on shows its name. */
export function TabBar<K extends string>({
  tabs,
  activeTab,
  onTabChange,
  label,
}: {
  tabs: readonly TabBarItem<K>[]
  activeTab: K
  onTabChange(name: K): void
  /** What VoiceOver calls the bar. */
  label: string
}) {
  const styles = useStyles()
  const { color } = usePalette()
  const bottom = useBottom()
  return (
    <View style={[styles.bar, { bottom }]} accessibilityRole="tablist" accessibilityLabel={label}>
      {tabs.map((tab) => {
        const on = tab.name === activeTab
        return (
          <Pressable
            key={tab.name}
            accessibilityRole="tab"
            accessibilityLabel={tab.label}
            accessibilityState={{ selected: on }}
            onPress={() => onTabChange(tab.name)}
            style={({ pressed }) => [styles.item, on && styles.on, pressed && pressable.pressed]}
          >
            <Icon name={tab.icon} size={22} color={on ? color.white : color.textSecondary} />
            {on && (
              <Text variant="nav" tone="white" maxFontSizeMultiplier={1.3}>
                {tab.label}
              </Text>
            )}
          </Pressable>
        )
      })}
    </View>
  )
}

const useStyles = themedStyles(({ color, gradient, shadow }) => ({
  bar: {
    position: "absolute",
    left: layout.pageSide,
    right: layout.pageSide,
    height: size.tabBar,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: space[8],
    borderRadius: radius.full,
    backgroundColor: color.tile,
    boxShadow: shadow.float,
  },
  item: {
    minWidth: size.tab,
    height: size.tab,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space[8],
    borderRadius: radius.full,
  },
  on: {
    paddingLeft: space[16],
    paddingRight: space[20],
    backgroundColor: color.action,
    backgroundImage: gradient.brand,
  },
}))
