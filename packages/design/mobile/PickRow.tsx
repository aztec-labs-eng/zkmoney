import type { ReactNode } from "react"
import { Pressable, View } from "react-native"
import { Avatar } from "./Avatar"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { themedStyles } from "./theme"
import { opacity, radius, size, space } from "./tokens"

export interface PickRowProps {
  /** Who the row is for: its title, and the initial on its disc. */
  name: string
  /** What sits at the end: an amount, or for a done row its status, such as Paid. */
  value?: string
  /** In place of the initial's disc, such as the link mark of a place anyone can take. */
  leading?: ReactNode
  /** A line under the name. */
  detail?: string
  checked?: boolean
  /** Picks the row. Unset, with no `action`, the row is done: dimmed, nothing to press. */
  onPick?(): void
  /** A button at the end in place of the radio, such as Pay. The row itself takes no press. */
  action?: ReactNode
  disabled?: boolean
}

/**
 * One row of a list to pick one from, such as the names on a split: the initial's disc, the name,
 * the value at the end, then a radio. A done row, such as a share already paid, is dimmed with its
 * value in the good tone. A row with an `action` offers that button instead of the radio.
 */
export function PickRow({
  name,
  value,
  leading,
  detail,
  checked = false,
  onPick,
  action,
  disabled,
}: PickRowProps) {
  const styles = useStyles()
  const done = !onPick && !action
  const body = (
    <>
      <View style={done && styles.dimmed}>
        {leading ?? <Avatar name={name} size={size.pickMark} />}
      </View>
      <View style={[styles.who, done && styles.dimmed]}>
        <Text variant="label" numberOfLines={1}>
          {name}
        </Text>
        {detail && (
          <Text variant="caption" tone="secondary">
            {detail}
          </Text>
        )}
      </View>
      {value !== undefined && (
        <Text variant="label" tone={done ? "good" : "primary"}>
          {value}
        </Text>
      )}
    </>
  )
  if (action)
    return (
      <View style={styles.row}>
        {body}
        {action}
      </View>
    )
  if (!onPick)
    return (
      <View
        style={[styles.row, styles.done]}
        accessible
        accessibilityLabel={[name, detail, value].filter(Boolean).join(", ")}
      >
        {body}
      </View>
    )
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked, disabled }}
      accessibilityLabel={[name, detail, value].filter(Boolean).join(", ")}
      disabled={disabled}
      onPress={disabled ? undefined : onPick}
      style={({ pressed }) => [
        styles.row,
        checked && styles.checked,
        disabled && !checked && styles.off,
        pressed && !disabled && pressable.pressed,
      ]}
    >
      {body}
      <View style={[styles.radio, checked && styles.radioChecked]}>
        {checked && <View style={styles.dot} />}
      </View>
    </Pressable>
  )
}

const useStyles = themedStyles(({ color }) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[12],
    paddingVertical: space[12],
    paddingHorizontal: space[16],
    borderRadius: radius[16],
    borderWidth: size.choiceRim,
    borderColor: color.tile,
    backgroundColor: color.tile,
  },
  checked: { borderColor: color.action },
  done: { backgroundColor: "transparent", borderWidth: 1, borderColor: color.hintRim },
  off: { opacity: opacity.off },
  dimmed: { opacity: opacity.done },
  who: { flex: 1, gap: space[4] },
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
