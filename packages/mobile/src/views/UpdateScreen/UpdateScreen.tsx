import { View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Backdrop, BrandTile, Button, size, space, Text, themedStyles } from "@obsidion/mobile-ds"
import { copy } from "./UpdateScreen.copy"

/**
 * The whole app while it runs a build older than the minimum zkmoney-api names: the reason, and one
 * button to the build's page in its store (src/logic/appUpdate/appUpdate.ts).
 */
export function UpdateScreen({ onUpdate }: { onUpdate(): void }) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  return (
    <View
      style={[
        styles.screen,
        { paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, space[24]) },
      ]}
    >
      <Backdrop />
      <View style={styles.words}>
        <BrandTile size={size.sheetAvatar} />
        <Text variant="title" align="center" accessibilityRole="header">
          {copy.title}
        </Text>
        <Text tone="secondary" align="center" style={styles.body}>
          {copy.body}
        </Text>
      </View>
      <Button title={copy.update} onPress={onUpdate} />
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  screen: {
    flex: 1,
    paddingHorizontal: space[24],
    backgroundColor: color.canvas,
  },
  words: { flex: 1, alignItems: "center", justifyContent: "center", gap: space[12] },
  body: { maxWidth: size.readable },
}))
