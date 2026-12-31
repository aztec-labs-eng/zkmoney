import { Pressable, StyleSheet, View } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { space } from "./tokens"

/** A switch between views of one list, in words, as a section's title: Home's "Transactions | Pending". */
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
            <Text variant="section" tone={on ? "primary" : "secondary"}>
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
})
