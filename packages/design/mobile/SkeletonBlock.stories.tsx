import type { Meta, StoryObj } from "@storybook/react-native"
import { StyleSheet } from "react-native"
import { Shimmer, SkeletonBlock } from "./Shimmer"
import { radius, size, skeleton } from "./tokens"

const meta = {
  title: "Status & Feedback/SkeletonBlock",
  component: SkeletonBlock,
  args: skeleton.title,
  render: (args) => (
    <Shimmer style={styles.fit}>
      <SkeletonBlock {...args} />
    </Shimmer>
  ),
} satisfies Meta<typeof SkeletonBlock>

export default meta
type Story = StoryObj<typeof meta>

export const Line: Story = {}

export const Figure: Story = { args: { ...skeleton.balance, radius: radius[12] } }

export const Circle: Story = {
  args: { width: size.rowMark, height: size.rowMark, radius: radius.full },
}

const styles = StyleSheet.create({ fit: { alignSelf: "flex-start" } })
