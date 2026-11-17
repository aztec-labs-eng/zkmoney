import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { ChatBubble } from "./ChatBubble"

const meta = {
  title: "Rows & Lists/ChatBubble",
  component: ChatBubble,
  args: {
    side: "right",
    state: "done",
    label: "Sent",
    amount: "-$42.00",
    time: "11:15",
    avatar: { name: "ada" },
    accessibilityLabel: "Transaction details",
    onPress: action("press"),
  },
} satisfies Meta<typeof ChatBubble>

export default meta
type Story = StoryObj<typeof meta>

export const Sent: Story = {}

export const Received: Story = {
  args: {
    side: "left",
    label: "Received",
    amount: "+$25.23",
    memo: "Pizza",
    avatar: { name: "Bo", colorKey: "bo" },
  },
}

export const Pending: Story = { args: { state: "pending", label: "Pending", time: "Pending" } }

export const Failed: Story = { args: { state: "failed", label: "Failed", time: "Failed" } }
