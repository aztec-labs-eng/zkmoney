import { withBackgrounds } from "@storybook/addon-ondevice-backgrounds"
import type { Preview } from "@storybook/react-native"
import { StyleSheet, View } from "react-native"
import { SafeAreaProvider } from "react-native-safe-area-context"
import { space } from "@obsidion/mobile-ds"
import { backgrounds, groups } from "./catalog"
import { StoryBar } from "./StoryBar"

const preview: Preview = {
  decorators: [
    (Story, { id, parameters }) => (
      <SafeAreaProvider>
        <StoryBar storyId={id} />
        <View style={parameters.layout === "fullscreen" ? styles.fullscreen : styles.padded}>
          <Story />
        </View>
      </SafeAreaProvider>
    ),
    withBackgrounds,
  ],
  parameters: {
    options: {
      storySort: { method: "alphabetical", order: ["Overview", ...groups] },
    },
    backgrounds: { default: "canvas", values: backgrounds },
  },
}

const styles = StyleSheet.create({
  fullscreen: { flex: 1 },
  padded: { flex: 1, justifyContent: "center", gap: space[16], padding: space[24] },
})

export default preview
