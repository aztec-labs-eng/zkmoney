import type { ReactNode } from "react"
import { Pressable, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/**
 * One of a few choices: the one that is on sits on the action gradient. `outline` is the quieter kind
 * a sheet of filters holds many of, where the ones that are on fill in. `icon` follows the label.
 */
export function Chip({
  label,
  active,
  outline,
  icon,
  onPress,
}: {
  label: string
  active: boolean
  outline?: boolean
  icon?: IconName
  onPress(): void
}) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        active && !outline && styles.on,
        outline && styles.outline,
        outline && active && styles.outlineOn,
        pressed && pressable.pressed,
      ]}
    >
      <Text variant="chip" tone={active ? (outline ? "primary" : "white") : "secondary"}>
        {label}
      </Text>
      {icon && <Icon name={icon} size={size.badgeLeadIcon} color={color.textSecondary} />}
    </Pressable>
  )
}

/** The chips' row, which wraps onto a second line when they run out of room. */
export function ChipRow({ children }: { children: ReactNode }) {
  const styles = useStyles()
  return <View style={styles.row}>{children}</View>
}

const useStyles = themedStyles(({ color, gradient }) => ({
  row: { flexDirection: "row", flexWrap: "wrap", gap: space[8] },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[6],
    paddingVertical: space[8],
    paddingHorizontal: space[16],
    borderRadius: radius.full,
    backgroundColor: color.tile,
  },
  on: { backgroundColor: color.action, backgroundImage: gradient.brand },
  outline: { borderWidth: 1, borderColor: color.doneRim },
  outlineOn: { borderColor: color.lensRim, backgroundColor: color.control },
}))
