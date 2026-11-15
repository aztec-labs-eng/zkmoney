import { Pressable, StyleSheet, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { color, size, space } from "./tokens"

/** The web wallet's home quick action: an icon tile and its caption. */
export function QuickAction({
  icon,
  label,
  onPress,
}: {
  icon: IconName
  label: string
  onPress(): void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.action, pressed && pressable.pressed]}
    >
      <View style={styles.tile}>
        <Icon name={icon} size={32} color={color.textSecondary} />
      </View>
      <Text variant="bodyMed" tone="secondary" style={styles.caption}>
        {label}
      </Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  action: { alignItems: "center", gap: space[8], width: size.tile },
  tile: {
    width: size.tile,
    height: size.tile,
    borderRadius: 15.69,
    borderWidth: 1,
    borderColor: color.cardRim,
    backgroundColor: color.glass,
    alignItems: "center",
    justifyContent: "center",
  },
  caption: { lineHeight: 17 },
})
