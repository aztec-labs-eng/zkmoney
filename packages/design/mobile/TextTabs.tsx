import { Pressable, StyleSheet, View } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { font, space } from "./tokens"

/** A switch between views of one list, in words: Home's "Transactions | Pending". */
export function TextTabs<K extends string>({
  items,
  value,
  onChange,
}: {
  items: readonly { key: K; label: string }[]
  value: K
  onChange(key: NoInfer<K>): void
}) {
  return (
    <View style={styles.tabs} accessibilityRole="tablist">
      {items.map((item) => {
        const on = item.key === value
        return (
          <Pressable
            key={item.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(item.key)}
            style={({ pressed }) => pressed && pressable.pressed}
          >
            <Text variant="lead" tone={on ? "primary" : "secondary"} style={on && styles.on}>
              {item.label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  tabs: { flexDirection: "row", gap: space[20] },
  on: { fontFamily: font.semiBold },
})
