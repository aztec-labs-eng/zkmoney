import type { ReactNode } from "react"
import { Pressable, View } from "react-native"
import { Announced } from "./Announced"
import { Icon } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { opacity, radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface ListRowProps {
  /** Before the text: a disc, a spinner. */
  leading?: ReactNode
  title?: string
  subtitle?: string
  /** `regular` is an option on a page, on its own tile; `large` is a person in a list or what a search found. */
  size?: "regular" | "large"
  /** VoiceOver reads the title out as it appears, such as a search result's. */
  announce?: boolean
  /** Before the chevron: what the row's person is to the user, such as Not a contact. */
  aside?: string
  /** Shows a chevron and makes the row a button. */
  onPress?(): void
  /** Dims the row, a choice this build can't take yet. */
  disabled?: boolean
  accessibilityLabel?: string
  accessibilityHint?: string
  /** In place of the title and subtitle. */
  children?: ReactNode
}

/** A row of a list: something to pick, or what a search found. */
export function ListRow({
  leading,
  title,
  subtitle,
  size: rowSize = "regular",
  announce,
  aside,
  onPress,
  disabled,
  accessibilityLabel,
  accessibilityHint,
  children,
}: ListRowProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const body = (
    <>
      {leading}
      {children ?? (
        <View style={styles.text}>
          {title &&
            (announce ? (
              <Announced variant="label">{title}</Announced>
            ) : (
              <Text variant="label">{title}</Text>
            ))}
          {subtitle && (
            <Text variant="caption" tone="secondary">
              {subtitle}
            </Text>
          )}
        </View>
      )}
      {aside && (
        <Text variant="caption" tone="secondary">
          {aside}
        </Text>
      )}
      {onPress && <Icon name="chevron-right" size={16} color={color.textPrimary} />}
    </>
  )
  const style = [
    styles.row,
    rowSize === "large" ? styles.large : styles.regular,
    disabled && styles.off,
  ]
  if (!onPress) {
    return (
      <View
        style={style}
        accessible={!!(title || accessibilityLabel)}
        accessibilityLabel={accessibilityLabel}
        accessibilityState={disabled ? { disabled } : undefined}
      >
        {body}
      </View>
    )
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      style={({ pressed }) => [style, pressed && pressable.pressed]}
    >
      {body}
    </Pressable>
  )
}

const useStyles = themedStyles(({ color }) => ({
  row: { flexDirection: "row", alignItems: "center", gap: space[16] },
  regular: { padding: space[16], borderRadius: radius[16], backgroundColor: color.tile },
  large: {
    minHeight: size.row,
    paddingVertical: space[12],
    paddingHorizontal: space[8],
    borderRadius: radius[12],
  },
  text: { flex: 1, gap: space[4] },
  off: { opacity: opacity.off },
}))
