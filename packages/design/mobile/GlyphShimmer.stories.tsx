import type { Meta, StoryObj } from "@storybook/react-native"
import { StyleSheet, View } from "react-native"
import { GlyphShimmer } from "./GlyphShimmer"
import { Text } from "./Text"

const meta = {
  title: "Status & Feedback/GlyphShimmer",
  component: GlyphShimmer,
  args: { active: true, children: null },
  render: ({ active }) => (
    <View style={styles.frame}>
      <GlyphShimmer active={active}>
        <Text variant="heroFit" numberOfLines={1}>
          $1,284
          <Text variant="cents" tone="secondary">
            .50
          </Text>
        </Text>
      </GlyphShimmer>
    </View>
  ),
} satisfies Meta<typeof GlyphShimmer>

export default meta
type Story = StoryObj<typeof meta>

export const Sweeping: Story = {}

export const Inactive: Story = { args: { active: false } }

const styles = StyleSheet.create({ frame: { alignItems: "center" } })
