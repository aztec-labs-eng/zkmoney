import { Pressable, StyleSheet, View } from "react-native"
import { Disc } from "./Disc"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { color, font, opacity, radius, size, space } from "./tokens"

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

/** Who is signed in: a disc that opens their receive code, and their name. */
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
        <Disc icon="qr-code" size={40} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={nameLabel}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onName}
        style={({ pressed }) => [styles.text, off, pressed && pressable.pressed]}
      >
        <Text variant="label" style={styles.name} numberOfLines={1} maxFontSizeMultiplier={1.3}>
          {name}
        </Text>
        <Text variant="fine" tone="secondary" style={styles.domain} maxFontSizeMultiplier={1.3}>
          {domain}
        </Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  chip: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    height: size.iconButton,
    paddingLeft: 5,
    paddingRight: space[12],
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.glassRim,
    backgroundColor: color.glass,
  },
  text: { flex: 1 },
  name: { fontFamily: font.semiBold, letterSpacing: -0.4 },
  domain: { letterSpacing: 1 },
  off: { opacity: opacity.off },
})
