import { Pressable, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { radius, size, space } from "./tokens"
import { Text } from "./Text"
import { themedStyles, usePalette } from "./theme"

export interface IconTileProps {
  icon: IconName
  label: string
  /** What VoiceOver reads, when it differs from `label`, such as a short form of an address. */
  accessibilityLabel?: string
  /** Where a label too long for the tile is cut: `middle` keeps an address's both ends. */
  ellipsize?: "tail" | "middle"
  onPress(): void
}

/** A round tile with an icon over its label, such as a saved wallet on Send to a wallet address. */
export function IconTile({
  icon,
  label,
  accessibilityLabel = label,
  ellipsize = "tail",
  onPress,
}: IconTileProps) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={({ pressed }) => [styles.tile, pressed && pressable.pressed]}
    >
      <View style={styles.disc}>
        <Icon name={icon} size={size.iconTileIcon} color={color.textPrimary} />
      </View>
      <Text variant="captionMed" align="center" numberOfLines={1} ellipsizeMode={ellipsize}>
        {label}
      </Text>
    </Pressable>
  )
}

const useStyles = themedStyles(({ color }) => ({
  tile: { width: size.iconTile, alignItems: "center", gap: space[8] },
  disc: {
    width: size.iconTileDisc,
    height: size.iconTileDisc,
    borderRadius: radius.full,
    backgroundColor: color.tile,
    alignItems: "center",
    justifyContent: "center",
  },
}))
