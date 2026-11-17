import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { ActivityRow } from "./ActivityRow"

const meta = {
  title: "Rows & Lists/ActivityRow",
  component: ActivityRow,
  args: {
    counterparty: "@ada",
    timestamp: "Today, 12:00",
    amount: "-$18.00",
    avatar: { name: "@ada" },
    onPress: action("press"),
  },
} satisfies Meta<typeof ActivityRow>

export default meta
type Story = StoryObj<typeof meta>

export const Sent: Story = {}

export const Received: Story = {
  args: { counterparty: "@bo", amount: "+$24.00", avatar: { name: "@bo" } },
}

export const Pending: Story = {
  args: { avatar: { icon: "clock-outline" }, status: { label: "Pending", tone: "pending" } },
}

export const Deposit: Story = {
  args: {
    counterparty: "Deposit",
    timestamp: "Today, 11:58",
    amount: "+$74.75",
    avatar: { icon: "arrow-down-circle" },
    status: { label: "Crediting", tone: "pending" },
  },
}

export const Paylink: Story = {
  args: {
    counterparty: "Requested via paylink",
    timestamp: "Today, 11:59",
    amount: "+$10.00",
    avatar: { icon: "link" },
    status: { label: "Unclaimed", tone: "awaitingClaim" },
    actions: [
      { title: "Share", icon: "share-forward", onPress: action("share") },
      { title: "Copy", tone: "gradient", icon: "copy", onPress: action("copy") },
    ],
  },
}

export const Still: Story = {
  args: { onPress: undefined, status: { label: "Failed", tone: "failed" } },
}
