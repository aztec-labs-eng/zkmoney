import { Pressable, StyleSheet, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { color, gradient, opacity, radius, size, space } from "./tokens"

export interface ButtonProps {
  title: string
  /** `gradient` is the brand capsule, for a surface's one main action. */
  buttonStyle?: "gradient" | "secondary"
  icon?: IconName
  isDisabled?: boolean
  onPress(): void
}

/** The web design system's `PrimaryGradientButton`, and its quieter secondary. */
export function Button({
  title,
  buttonStyle = "gradient",
  icon,
  isDisabled,
  onPress,
}: ButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: isDisabled }}
      disabled={isDisabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        buttonStyle === "gradient"
          ? isDisabled
            ? styles.gradientOff
            : styles.gradient
          : styles.secondary,
        isDisabled && buttonStyle === "secondary" && styles.secondaryOff,
        pressed && pressable.pressed,
      ]}
    >
      <View style={styles.body}>
        {icon && <Icon name={icon} size={24} color={isDisabled ? color.textMuted : color.white} />}
        <Text variant="cta" tone={isDisabled ? "off" : "white"}>
          {title}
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
  gradient: { backgroundImage: gradient.brand },
  gradientOff: { backgroundColor: color.buttonOff, backgroundImage: gradient.brandOff },
  secondary: { backgroundColor: color.pill, borderWidth: 1, borderColor: color.pill },
  secondaryOff: { opacity: opacity.off },
  body: { flexDirection: "row", alignItems: "center", gap: space[8] },
})
