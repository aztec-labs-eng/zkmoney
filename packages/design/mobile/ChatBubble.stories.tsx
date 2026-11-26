import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { ChatBubble } from "./ChatBubble"

const meta = {
  title: "Rows & Lists/ChatBubble",
  component: ChatBubble,
  args: {
    side: "right",
    label: "Sent",
    icon: "forward",
    tone: "plain",
    amount: "-$42.00",
    time: "11:15",
    tick: "mined",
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
    icon: "reply",
    amount: "+$25.23",
    memo: "Pizza",
    avatar: { name: "Bo" },
  },
}

export const Pending: Story = {
  args: { label: "Pending", icon: "clock-outline", time: "Pending", tick: "sent" },
}

export const Failed: Story = {
  args: {
    label: "Failed",
    icon: "reply-slash",
    tone: "error",
    struck: true,
    time: "Failed",
    tick: "none",
  },
}

export const OwesYou: Story = {
  args: {
    label: "Owes you",
    icon: "clock",
    tone: "request",
    amount: "$10.00",
    tick: "none",
    onPress: undefined,
    actions: [
      { label: "Cancel", onPress: action("cancel") },
      { label: "Remind", onPress: action("remind") },
    ],
  },
}

export const YouOwe: Story = {
  args: {
    side: "left",
    label: "You owe",
    icon: "clock",
    tone: "request",
    amount: "$4.00",
    memo: "Pizza",
    tick: "none",
    avatar: { name: "Bo" },
    onPress: undefined,
    actions: [
      { label: "Decline", onPress: action("decline"), secondary: true },
      { label: "Send", onPress: action("send") },
    ],
  },
}

export const YouPaid: Story = {
  args: {
    side: "left",
    label: "You paid",
    icon: "check",
    tone: "settled",
    amount: "$4.00",
    tick: "none",
  },
}
