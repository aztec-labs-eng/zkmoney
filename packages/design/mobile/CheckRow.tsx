import type { ReactNode } from "react"
import { Pressable, View } from "react-native"
import { Icon } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { themedStyles, usePalette } from "./theme"
import { radius, space } from "./tokens"

export interface CheckRowProps {
  checked: boolean
  onChange(checked: boolean): void
  /** What VoiceOver reads for the box, which shows no words of its own. */
  label: string
  /** The words beside the box. A link inside them opens on its own press. */
  children: ReactNode
}

/**
 * A box to tick, with words beside it that can hold links, such as terms a move into Savings
 * accepts. A press on the words outside a link ticks it too.
 */
export function CheckRow({ checked, onChange, label, children }: CheckRowProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const toggle = () => onChange(!checked)
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={label}
        accessibilityState={{ checked }}
        hitSlop={space[8]}
        onPress={toggle}
        style={({ pressed }) => [
          styles.box,
          checked && styles.checked,
          pressed && pressable.pressed,
        ]}
      >
        {checked && <Icon name="check" size={BOX - space[8]} color={color.white} />}
      </Pressable>
      <Text style={styles.words} onPress={toggle}>
        {children}
      </Text>
    </View>
  )
}

/** The box's side. */
const BOX = 24

const useStyles = themedStyles(({ color }) => ({
  row: { flexDirection: "row", alignItems: "flex-start", gap: space[12] },
  box: {
    width: BOX,
    height: BOX,
    borderRadius: radius[8],
    borderWidth: 1.5,
    borderColor: color.textMuted,
    alignItems: "center",
    justifyContent: "center",
  },
  checked: { backgroundColor: color.action, borderColor: color.action },
  words: { flex: 1 },
}))
