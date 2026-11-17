import { withBackgrounds } from "@storybook/addon-ondevice-backgrounds"
import type { Preview } from "@storybook/react-native"
import { StyleSheet, View } from "react-native"
import { SafeAreaProvider } from "react-native-safe-area-context"
import { color, space } from "@obsidion/mobile-ds"

const preview: Preview = {
  decorators: [
    (Story, { parameters }) => (
      <SafeAreaProvider>
        <View style={parameters.layout === "fullscreen" ? styles.fullscreen : styles.padded}>
          <Story />
        </View>
      </SafeAreaProvider>
    ),
    withBackgrounds,
  ],
  parameters: {
    options: {
      storySort: {
        order: [
          "Foundations",
          "Buttons",
          "Avatars",
          "Status & Feedback",
          "Rows & Lists",
          "Navigation",
          "Payments",
          "Sheets & Modals",
          "Backgrounds",
        ],
      },
    },
    backgrounds: {
      default: "canvas",
      values: [
        { name: "canvas", value: color.canvas },
        { name: "sheet", value: color.sheet },
      ],
    },
  },
}

const styles = StyleSheet.create({
  fullscreen: { flex: 1 },
  padded: { flex: 1, justifyContent: "center", gap: space[16], padding: space[24] },
})

export default preview
