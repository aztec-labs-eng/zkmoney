import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { ActivityRow, type ActivityRowProps } from "./ActivityRow"
import { RowGroup } from "./RowGroup"

const Row = (props: ActivityRowProps) => (
  <RowGroup>
    <ActivityRow {...props} />
  </RowGroup>
)

const meta = {
  title: "Rows & Lists/ActivityRow",
  component: Row,
  args: {
    counterparty: "@ada",
    timestamp: "12:00",
    amount: "-$18.00",
    icon: "arrow-up-right",
    onPress: action("press"),
  },
} satisfies Meta<typeof Row>

export default meta
type Story = StoryObj<typeof meta>

export const Sent: Story = {}

export const Received: Story = {
  args: { counterparty: "@bo", amount: "+$24.00", tone: "in", icon: "arrow-down-left" },
}

export const Sending: Story = {
  args: {
    timestamp: "",
    detail: "Sending…",
    tone: "muted",
    badge: { state: "progress", label: "In progress" },
  },
}

export const Deposit: Story = {
  args: {
    counterparty: "Ethereum",
    detail: "0x9a2F…55aa",
    amount: "+$74.75",
    tone: "in",
    icon: "arrow-down",
  },
}

export const Withdrawal: Story = {
  args: { counterparty: "Ethereum", detail: "0x8d2F…41c9", icon: "arrow-line-right" },
}

export const SavingsMove: Story = {
  args: {
    counterparty: "USDC vault",
    detail: "Moved from Wallet",
    amount: "$2,259.50",
    coin: "USDC",
  },
}

export const Delayed: Story = {
  args: {
    counterparty: "USDS vault",
    timestamp: "",
    detail: "Delayed",
    amount: "$40.00",
    coin: "USDS",
    badge: { state: "waiting", label: "Delayed" },
  },
}

export const NeedsRecovery: Story = {
  args: {
    counterparty: "USDS vault",
    detail: "Needs recovery",
    amount: "$40.00",
    coin: "USDS",
    badge: { state: "recovery", label: "Needs recovery" },
  },
}

export const Paylink: Story = {
  args: {
    counterparty: "Paylink",
    detail: "Unclaimed",
    amount: "-$10.00",
    icon: "link",
    actions: [
      { title: "Share", icon: "share-forward", onPress: action("share") },
      { title: "Copy", tone: "gradient", icon: "copy", onPress: action("copy") },
    ],
  },
}

export const RequestReceived: Story = {
  args: {
    counterparty: "Bo",
    detail: "Asked you",
    timestamp: "Today, 10:30",
    amount: "$24.00",
    person: "Bo",
    badge: { state: "waiting", label: "You owe" },
    actions: [
      { title: "Decline", onPress: action("decline") },
      { title: "Pay", tone: "gradient", onPress: action("pay") },
    ],
  },
}

export const Reminded: Story = {
  args: {
    counterparty: "Bo",
    detail: "You asked",
    amount: "$9.50",
    person: "Bo",
    actions: [
      { title: "Cancel request", onPress: action("cancel") },
      { title: "Reminder sent", tone: "gradient", disabled: true, onPress: action("remind") },
    ],
  },
}

export const Still: Story = {
  args: {
    onPress: undefined,
    detail: "Failed",
    tone: "failed",
    badge: { state: "failed", label: "Failed" },
  },
}
