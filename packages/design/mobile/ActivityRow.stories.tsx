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
    mark: { icon: "arrow-up-right", tone: "debit" },
    onPress: action("press"),
  },
} satisfies Meta<typeof ActivityRow>

export default meta
type Story = StoryObj<typeof meta>

export const Sent: Story = {}

export const Received: Story = {
  args: {
    counterparty: "@bo",
    amount: "+$24.00",
    mark: { icon: "arrow-down-left", tone: "credit" },
  },
}

export const Pending: Story = {
  args: {
    mark: { icon: "arrow-up-right", tone: "pending" },
    status: { label: "Pending", tone: "pending" },
  },
}

export const Deposit: Story = {
  args: {
    counterparty: "Deposit",
    timestamp: "Today, 11:58",
    amount: "+$74.75",
    mark: { icon: "arrow-down-left", tone: "pending" },
    status: { label: "Crediting", tone: "pending" },
  },
}

export const Paylink: Story = {
  args: {
    counterparty: "Requested via paylink",
    timestamp: "Today, 11:59",
    amount: "+$10.00",
    mark: { icon: "link", tone: "pending" },
    status: { label: "Unclaimed", tone: "awaitingClaim" },
    actions: [
      { title: "Share", icon: "share-forward", onPress: action("share") },
      { title: "Copy", tone: "gradient", icon: "copy", onPress: action("copy") },
    ],
  },
}

export const Still: Story = {
  args: {
    onPress: undefined,
    mark: { icon: "arrow-up-right", tone: "failed" },
    status: { label: "Failed", tone: "failed" },
  },
}
