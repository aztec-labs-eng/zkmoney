import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { NotificationRow } from "./NotificationRow"

const meta = {
  title: "Rows & Lists/NotificationRow",
  component: NotificationRow,
} satisfies Meta<typeof NotificationRow>

export default meta
type Story = StoryObj<typeof meta>

export const Unread: Story = {
  args: {
    title: "Paylink claimed",
    description: "@leo paid you $25.00",
    timestamp: "02 November, 10:38",
    mark: { icon: "check", tone: "brand" },
    unread: "Unread",
    onPress: action("press"),
    dismiss: { label: "Dismiss", action: action("dismiss") },
  },
}

export const Read: Story = {
  args: {
    title: "Withdrawal complete",
    description: "$5.41 sent to Ethereum",
    timestamp: "04 November, 13:06",
    mark: { icon: "check", tone: "brand" },
  },
}

export const Pending: Story = {
  args: {
    title: "Sending",
    description: "$12.00 to @ada",
    timestamp: "Today, 09:12",
    mark: "pending",
    unread: "Unread",
  },
}

export const Failed: Story = {
  args: {
    title: "Payment failed",
    description: "The network dropped it. Your funds stayed in your wallet.",
    timestamp: "01 November, 18:02",
    mark: { icon: "alert", tone: "bad" },
    unread: "Unread",
  },
}
