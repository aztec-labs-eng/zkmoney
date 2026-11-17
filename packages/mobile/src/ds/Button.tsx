import { Pressable, StyleSheet, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { color, gradient, opacity, radius, size, space } from "./tokens"

export interface ButtonProps {
  label: string
  /** `primary` is the gradient capsule, for a surface's one main action. */
  kind?: "primary" | "secondary"
  icon?: IconName
  disabled?: boolean
  onPress(): void
}

/** The web design system's `PrimaryGradientButton`, and its quieter secondary. */
export function Button({ label, kind = "primary", icon, disabled, onPress }: ButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        kind === "primary" ? (disabled ? styles.primaryOff : styles.primary) : styles.secondary,
        disabled && kind === "secondary" && styles.secondaryOff,
        pressed && pressable.pressed,
      ]}
    >
      <View style={styles.body}>
        {icon && <Icon name={icon} size={24} color={disabled ? color.textMuted : color.white} />}
        <Text variant="cta" tone={disabled ? "off" : "white"}>
          {label}
        </Text>
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  button: {
    minHeight: size.cta,
    paddingHorizontal: space[16],
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  primary: { backgroundImage: gradient.brand },
  primaryOff: { backgroundColor: color.buttonOff, backgroundImage: gradient.brandOff },
  secondary: { backgroundColor: color.pill, borderWidth: 1, borderColor: color.pill },
  secondaryOff: { opacity: opacity.off },
  body: { flexDirection: "row", alignItems: "center", gap: space[8] },
})
