import { Pressable, StyleSheet } from "react-native"
import { Icon } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { size, space } from "./tokens"
import { usePalette } from "./theme"

const SHOWN = 12

/** `0x123...cdef`: the web's `truncateMiddle(hash, 12)`, as a hash link shows it. */
export function shortHash(text: string) {
  if (text.length <= SHOWN) return text
  const chars = SHOWN - 3
  return `${text.slice(0, Math.ceil(chars / 2))}...${text.slice(-Math.floor(chars / 2))}`
}

export interface HashLinkProps {
  hash: string
  onPress(): void
}

/** A transaction's hash, shortened in the middle, that opens it in the explorer. */
export function HashLink({ hash, onPress }: HashLinkProps) {
  const { color } = usePalette()
  return (
    <Pressable
      accessibilityRole="link"
      hitSlop={space[8]}
      onPress={onPress}
      style={({ pressed }) => [styles.link, pressed && pressable.pressed]}
    >
      <Text variant="bodyMed">{shortHash(hash)}</Text>
      <Icon name="share-box" size={size.hashIcon} color={color.textPrimary} />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  link: { flexDirection: "row", alignItems: "center", gap: space[6] },
})
