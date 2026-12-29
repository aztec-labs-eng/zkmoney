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

export const Centered: Story = {
  args: { icon: "check", label: "Your balance after: $9.29.", center: true },
}

export const OnATile: Story = {
  args: { icon: "info", label: "In the real app, your passkey approves this.", tile: true },
}

export const QuotedNoteOnATile: Story = {
  args: {
    icon: "chat-bubble",
    label: "“Thanks for covering lunch on Friday and the taxi back to the office”",
    spoken: "Thanks for covering lunch on Friday and the taxi back to the office",
    tile: true,
  },
}
