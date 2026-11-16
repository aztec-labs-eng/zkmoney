import { Pressable, StyleSheet, View } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { space } from "./tokens"

export interface LinkRowProps {
  links: { label: string; onPress(): void }[]
}

/** Small links side by side, such as the landing's terms and privacy policy. */
export function LinkRow({ links }: LinkRowProps) {
  return (
    <View style={styles.row}>
      {links.map(({ label, onPress }) => (
        <Pressable
          key={label}
          accessibilityRole="link"
          hitSlop={space[8]}
          onPress={onPress}
          style={({ pressed }) => pressed && pressable.pressed}
        >
          <Text variant="fineMed" tone="secondary">
            {label}
          </Text>
        </Pressable>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", justifyContent: "center", gap: space[24] },
})
