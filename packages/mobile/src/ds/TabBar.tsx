import { Pressable, StyleSheet, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { color, opacity, radius, shadow, size, space } from "./tokens"

export interface TabBarItem<K extends string> {
  name: K
  icon: IconName
  label: string
}

/** The tab bar's height, the safe area under it included. */
export function useTabBarHeight() {
  return size.tabBar + useSafeAreaInsets().bottom
}

/** The phone shell's tab bar, at the foot of the screen. */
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
  const insets = useSafeAreaInsets()
  const height = useTabBarHeight()
  return (
    <View
      style={[styles.bar, { height, paddingBottom: insets.bottom }]}
      accessibilityRole="tablist"
      accessibilityLabel={label}
    >
      {tabs.map((tab) => {
        const on = tab.name === activeTab
        return (
          <Pressable
            key={tab.name}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => onTabChange(tab.name)}
            style={({ pressed }) => [styles.item, !on && styles.idle, pressed && pressable.pressed]}
          >
            <Icon name={tab.icon} size={24} color={color.textPrimary} />
            <Text maxFontSizeMultiplier={1.3}>{tab.label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  bar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    alignItems: "flex-start",
    paddingTop: 6,
    paddingHorizontal: space[12],
    borderTopLeftRadius: radius[16],
    borderTopRightRadius: radius[16],
    backgroundColor: color.sheet,
    boxShadow: shadow.tabBar,
  },
  item: { flex: 1, height: 55, alignItems: "center", justifyContent: "center", gap: space[2] },
  idle: { opacity: opacity.idle },
})
