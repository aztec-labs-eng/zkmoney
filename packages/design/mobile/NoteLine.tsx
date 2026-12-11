import { View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/**
 * A line of status on the page itself: an icon and a few words in the secondary color, such as why
 * a button is off. With `tile`, it sits centered on a tile with its words centered, as a note under
 * a sheet's centered head. With `center`, it sits centered with no tile. `spoken` is what VoiceOver reads when the words show marks it shouldn't,
 * such as a quoted note's quotes.
 */
export function NoteLine({
  icon,
  label,
  spoken = label,
  tile,
  center,
}: {
  icon: IconName
  label: string
  spoken?: string
  tile?: boolean
  center?: boolean
}) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <View
      style={[styles.line, tile && styles.tile, center && styles.center]}
      accessible
      accessibilityLabel={spoken}
    >
      <Icon name={icon} size={size.noteIcon} color={color.textSecondary} />
      <Text
        variant="caption"
        tone="secondary"
        style={tile || center ? styles.tileWords : styles.words}
      >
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
  center: { alignSelf: "center", alignItems: "center" },
  words: { flex: 1 },
  tileWords: { flexShrink: 1, textAlign: "center" },
}))
