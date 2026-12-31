import { Pressable, StyleSheet, View } from "react-native"
import { Disc } from "./Disc"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { opacity, size, space } from "./tokens"

export interface IdentityChipProps {
  /** `@alice`, or a shortened address. */
  name: string
  /** Under the name: `.zk.money`, or why there is no name. */
  domain: string
  /** What VoiceOver reads for the code disc and for the name. */
  codeLabel: string
  nameLabel: string
  disabled?: boolean
  onCode(): void
  onName(): void
}

/** Who is signed in, at the head of the menu: a disc that opens their receive code, and their name. */
export function IdentityChip({
  name,
  domain,
  codeLabel,
  nameLabel,
  disabled,
  onCode,
  onName,
}: IdentityChipProps) {
  const off = disabled && styles.off
  return (
    <View style={styles.chip}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={codeLabel}
        accessibilityState={{ disabled }}
        disabled={disabled}
        hitSlop={space[4]}
        onPress={onCode}
        style={({ pressed }) => [off, pressed && pressable.pressed]}
      >
        <Disc icon="qr-code" size={size.optionMark} shape="tile" />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={nameLabel}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onName}
        style={({ pressed }) => [styles.text, off, pressed && pressable.pressed]}
      >
        <Text variant="label" numberOfLines={1} maxFontSizeMultiplier={1.3}>
          {name}
        </Text>
        <Text variant="caption" tone="secondary" maxFontSizeMultiplier={1.3}>
          {domain}
        </Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[12],
    padding: space[8],
  },
  text: { flex: 1, gap: space[2] },
  off: { opacity: opacity.off },
})
