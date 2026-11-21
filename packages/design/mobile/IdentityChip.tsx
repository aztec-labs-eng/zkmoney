import { Pressable, StyleSheet, View } from "react-native"
import { Avatar } from "./Avatar"
import { Disc } from "./Disc"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { opacity, radius, size, space } from "./tokens"
import { themedStyles } from "./theme"

export type IdentityChipProps =
  | {
      /** The account alone, as a small capsule nothing presses: its initial and its name. */
      compact: true
      /** `@alice`. */
      name: string
    }
  | {
      compact?: false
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

/**
 * Who is signed in, at the head of the menu: a disc that opens their receive code, and their name.
 * `compact` is the account as a capsule, such as the remembered @tag under the launch tile.
 */
export function IdentityChip(props: IdentityChipProps) {
  if (props.compact) return <CompactChip name={props.name} />
  const { name, domain, codeLabel, nameLabel, disabled, onCode, onName } = props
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

function CompactChip({ name }: { name: string }) {
  const themed = useStyles()
  return (
    <View style={themed.compact} accessible accessibilityLabel={name}>
      <Avatar name={name} size={size.chipAvatar} />
      <Text variant="label" numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {name}
      </Text>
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

const useStyles = themedStyles(({ color }) => ({
  compact: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    gap: space[8],
    paddingVertical: space[4],
    paddingLeft: space[4],
    paddingRight: space[12],
    borderRadius: radius.full,
    backgroundColor: color.tile,
  },
}))
