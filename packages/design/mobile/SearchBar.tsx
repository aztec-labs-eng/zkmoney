import { useRef, type ComponentRef } from "react"
import { Pressable, View, type LayoutRectangle } from "react-native"
import { Glass, liquidGlass } from "./Glass"
import { Icon } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { opacity, radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface SearchBarProps {
  /** What VoiceOver calls it. */
  label: string
  placeholder: string
  /** Opens the search, such as `SearchOverlay`, with where the capsule sits in the window. */
  onPress(at?: LayoutRectangle): void
  /** It opens nothing, as while the account it would search for has not opened. */
  disabled?: boolean
}

/** The top bar's search: a capsule of Liquid Glass from iOS 26 that a tap opens into the search. */
export function SearchBar({ label, placeholder, onPress, disabled }: SearchBarProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const bar = useRef<ComponentRef<typeof View>>(null)
  return (
    <Pressable
      ref={bar}
      accessibilityRole="search"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        const node = bar.current
        if (!node) return onPress()
        node.measureInWindow((x, y, width, height) => onPress({ x, y, width, height }))
      }}
      style={({ pressed }) => [
        styles.bar,
        disabled && styles.off,
        pressed && !liquidGlass && pressable.pressed,
      ]}
    >
      <Glass fill={color.tile} interactive style={styles.capsule}>
        <Icon name="search-field" size={18} color={color.textSecondary} />
        <Text variant="bodyMed" tone="secondary" numberOfLines={1} maxFontSizeMultiplier={1.3}>
          {placeholder}
        </Text>
      </Glass>
    </Pressable>
  )
}

const useStyles = themedStyles(() => ({
  bar: { flex: 1 },
  capsule: {
    minHeight: size.iconButton + space[4],
    flexDirection: "row",
    alignItems: "center",
    gap: space[8],
    paddingHorizontal: space[16],
    borderRadius: radius.full,
  },
  off: { opacity: opacity.off },
}))
