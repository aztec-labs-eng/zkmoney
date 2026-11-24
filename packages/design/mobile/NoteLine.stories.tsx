import type { Meta, StoryObj } from "@storybook/react-native"
import { NoteLine } from "./NoteLine"

const meta = {
  title: "Status & Feedback/NoteLine",
  component: NoteLine,
  args: {
    icon: "clock-outline",
    label: "Send opens again once your payment to @leo is in a block.",
  },
} satisfies Meta<typeof NoteLine>

export default meta
type Story = StoryObj<typeof meta>

export const WaitingForABlock: Story = {}

export const OnATile: Story = {
  args: { icon: "info", label: "In the real app, your passkey approves this.", tile: true },
}
