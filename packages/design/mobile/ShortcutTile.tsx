import { Pressable, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { radius, size, space } from "./tokens"
import { Text } from "./Text"
import { themedStyles, usePalette } from "./theme"

export interface ShortcutTileProps {
  icon: IconName
  label: string
  onPress(): void
}

/**
 * A square card with an icon in a disc over its label, such as a page the empty search opens. It
 * takes an even share of its row, so three in a row make a grid.
 */
export function ShortcutTile({ icon, label, onPress }: ShortcutTileProps) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.tile, pressed && pressable.pressed]}
    >
      <View style={styles.disc}>
        <Icon name={icon} size={size.shortcutIcon} color={color.textPrimary} />
      </View>
      <Text variant="captionMed" align="center" numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {label}
      </Text>
    </Pressable>
  )
}

const useStyles = themedStyles(({ color }) => ({
  tile: {
    flex: 1,
    aspectRatio: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space[8],
    padding: space[8],
    borderRadius: radius[16],
    backgroundColor: color.control,
  },
  disc: {
    width: size.shortcutDisc,
    height: size.shortcutDisc,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.tile,
  },
}))
