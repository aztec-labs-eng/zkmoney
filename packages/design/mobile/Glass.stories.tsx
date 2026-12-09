import type { Meta, StoryObj } from "@storybook/react-native"
import { StyleSheet, View } from "react-native"
import { Glass } from "./Glass"
import { Text } from "./Text"
import { radius, space } from "./tokens"
import { usePalette } from "./theme"

function OverStripes({ interactive }: { interactive?: boolean }) {
  const { color } = usePalette()
  return (
    <View style={styles.stage}>
      {[color.action, color.good, color.warn, color.bad].map((stripe) => (
        <View key={String(stripe)} style={[styles.stripe, { backgroundColor: stripe }]} />
      ))}
      <Glass fill={color.tile} interactive={interactive} style={styles.glass}>
        <Text variant="bodyMed">{interactive ? "Interactive glass" : "Glass"}</Text>
      </Glass>
    </View>
  )
}

const meta = {
  title: "Surfaces/Glass",
  component: OverStripes,
} satisfies Meta<typeof OverStripes>

export default meta
type Story = StoryObj<typeof meta>

export const Surface: Story = {}

export const Interactive: Story = { args: { interactive: true } }

const styles = StyleSheet.create({
  stage: { height: 160, justifyContent: "center" },
  stripe: { height: 40 },
  glass: {
    position: "absolute",
    left: space[24],
    right: space[24],
    padding: space[24],
    alignItems: "center",
    borderRadius: radius[24],
  },
})
