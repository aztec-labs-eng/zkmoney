import { View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/**
 * A line of status on the page itself: an icon and a few words in the secondary color, such as why
 * a button is off. With `tile`, it sits centered on a tile, as a note under a sheet's centered head.
 */
export function NoteLine({ icon, label, tile }: { icon: IconName; label: string; tile?: boolean }) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <View style={[styles.line, tile && styles.tile]} accessible accessibilityLabel={label}>
      <Icon name={icon} size={size.noteIcon} color={color.textSecondary} />
      <Text variant="caption" tone="secondary" style={tile ? styles.tileWords : styles.words}>
        {label}
      </Text>
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  line: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space[8],
    paddingHorizontal: space[4],
  },
  tile: {
    alignSelf: "center",
    alignItems: "center",
    paddingHorizontal: space[16],
    paddingVertical: space[12],
    borderRadius: radius[16],
    backgroundColor: color.tile,
  },
  words: { flex: 1 },
  tileWords: { flexShrink: 1 },
}))
