import { View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { Text } from "./Text"
import { size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/**
 * A line of status on the page itself, with no tile: an icon and a few words in the secondary
 * color, such as why a button is off.
 */
export function NoteLine({ icon, label }: { icon: IconName; label: string }) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <View style={styles.line} accessible accessibilityLabel={label}>
      <Icon name={icon} size={size.noteIcon} color={color.textSecondary} />
      <Text variant="caption" tone="secondary" style={styles.words}>
        {label}
      </Text>
    </View>
  )
}

const useStyles = themedStyles(() => ({
  line: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space[8],
    paddingHorizontal: space[4],
  },
  words: { flex: 1 },
}))
