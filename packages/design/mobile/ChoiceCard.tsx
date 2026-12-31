import type { ReactNode } from "react"
import { Pressable, View } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { themedStyles } from "./theme"
import { opacity, radius, size, space } from "./tokens"

export interface ChoiceCardProps {
  title: string
  checked: boolean
  onPress(): void
  disabled?: boolean
  /** The choice waits on a read, such as a quote. */
  busy?: boolean
  /** What VoiceOver reads; the title when unset. */
  label?: string
  /** The lines under the title, such as a time and a fee. */
  children?: ReactNode
}

/**
 * One option of a single choice, drawn as a card with its title and a radio. Cards that share a
 * row share its width, so a `radiogroup` view lays them out side by side.
 */
export function ChoiceCard({
  title,
  checked,
  onPress,
  disabled,
  busy,
  label,
  children,
}: ChoiceCardProps) {
  const styles = useStyles()
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked, disabled, busy }}
      accessibilityLabel={label ?? title}
      disabled={disabled}
      onPress={disabled ? undefined : onPress}
      style={({ pressed }) => [
        styles.card,
        checked && styles.checked,
        disabled && !checked && styles.off,
        pressed && !disabled && pressable.pressed,
      ]}
    >
      <View style={styles.top}>
        <Text variant="label">{title}</Text>
        <View style={[styles.radio, checked && styles.radioChecked]}>
          {checked && <View style={styles.dot} />}
        </View>
      </View>
      {children}
    </Pressable>
  )
}

const useStyles = themedStyles(({ color }) => ({
  card: {
    flex: 1,
    gap: space[4],
    padding: space[12],
    borderRadius: radius[16],
    borderWidth: size.choiceRim,
    borderColor: color.tile,
    backgroundColor: color.tile,
  },
  checked: { borderColor: color.action },
  off: { opacity: opacity.off },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  radio: {
    width: size.radio,
    height: size.radio,
    borderRadius: radius.full,
    borderWidth: size.choiceRim,
    borderColor: color.textMuted,
    alignItems: "center",
    justifyContent: "center",
  },
  radioChecked: { borderColor: color.action, backgroundColor: color.action },
  dot: {
    width: size.dot,
    height: size.dot,
    borderRadius: radius.full,
    backgroundColor: color.white,
  },
}))
