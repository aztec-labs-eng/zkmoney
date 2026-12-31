import { Pressable, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { GradientSpinner } from "./Spinner"
import { Text } from "./Text"
import { opacity, radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface ButtonProps {
  title: string
  /**
   * `gradient` is the action capsule, for a surface's one main action. `danger` is for an action
   * that takes something back or ends it, such as Cancel link.
   */
  buttonStyle?: "gradient" | "secondary" | "danger"
  icon?: IconName
  isDisabled?: boolean
  /** Its action runs: a spinner takes the icon's place, and the button takes no press. */
  busy?: boolean
  onPress(): void
}

/**
 * The redesign's capsule button: the main action on the gradient, its quieter secondary, and the
 * danger capsule for an action that ends something.
 */
export function Button({
  title,
  buttonStyle = "gradient",
  icon,
  isDisabled,
  busy,
  onPress,
}: ButtonProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const ink =
    buttonStyle === "gradient"
      ? color.white
      : buttonStyle === "danger"
      ? color.bad
      : color.textPrimary
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: isDisabled, busy }}
      disabled={isDisabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        styles[buttonStyle],
        isDisabled && styles.off,
        pressed && pressable.pressed,
      ]}
    >
      <View style={styles.body}>
        {busy ? (
          <GradientSpinner size={20} color={ink} />
        ) : (
          icon && <Icon name={icon} size={20} color={ink} />
        )}
        <Text variant="cta" align="center" style={[styles.label, { color: ink }]}>
          {title}
        </Text>
      </View>
    </Pressable>
  )
}

const useStyles = themedStyles(({ color, gradient }) => ({
  button: {
    minHeight: size.cta,
    paddingVertical: space[12],
    paddingHorizontal: space[24],
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  gradient: { backgroundColor: color.action, backgroundImage: gradient.brand },
  secondary: { backgroundColor: color.control },
  danger: { backgroundColor: color.danger },
  off: { opacity: opacity.off },
  body: { flexDirection: "row", alignItems: "center", gap: space[8] },
  label: { flexShrink: 1 },
}))
