import { Pressable, View } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { opacity, radius, size, space } from "./tokens"
import { themedStyles } from "./theme"

/** A strip that says something about the page, with the action it offers: Not in your contacts. */
export function NoticeRow({
  label,
  action,
  disabled,
  onPress,
}: {
  label: string
  action: string
  disabled?: boolean
  onPress(): void
}) {
  const styles = useStyles()
  return (
    <View style={styles.row}>
      <Text variant="field" tone="secondary" style={styles.label}>
        {label}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [
          styles.button,
          disabled && styles.off,
          pressed && pressable.pressed,
        ]}
      >
        <Text variant="bodyBold">{action}</Text>
      </Pressable>
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[12],
    paddingVertical: space[10],
    paddingHorizontal: space[16],
    borderRadius: radius[16],
    backgroundColor: color.tile,
  },
  label: { flex: 1 },
  button: {
    height: size.rowButton,
    justifyContent: "center",
    paddingHorizontal: space[12],
    borderRadius: radius.full,
    backgroundColor: color.control,
  },
  off: { opacity: opacity.off },
}))
