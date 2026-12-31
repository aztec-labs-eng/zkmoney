import type { Meta, StoryObj } from "@storybook/react-native"
import { StyleSheet, View } from "react-native"
import { Shimmer, SkeletonBlock } from "./Shimmer"
import { radius, size, skeleton, space } from "./tokens"

const meta = {
  title: "Status & Feedback/Shimmer",
  component: Shimmer,
  args: { active: true, children: null },
  render: ({ active }) => (
    <Shimmer active={active} style={styles.frame}>
      <SkeletonBlock width={size.rowMark} height={size.rowMark} radius={radius.full} />
      <View style={styles.lines}>
        <SkeletonBlock {...skeleton.title} />
        <SkeletonBlock {...skeleton.time} />
      </View>
      <SkeletonBlock {...skeleton.amount} />
    </Shimmer>
  ),
} satisfies Meta<typeof Shimmer>

export default meta
type Story = StoryObj<typeof meta>

export const Sweeping: Story = {}

export const Still: Story = { args: { active: false } }

const styles = StyleSheet.create({
  frame: { flexDirection: "row", alignItems: "center", gap: space[16] },
  lines: { flex: 1, gap: space[8] },
})
