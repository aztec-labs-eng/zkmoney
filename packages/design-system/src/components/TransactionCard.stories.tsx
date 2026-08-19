import type { Meta, StoryObj } from "@storybook/react-vite"
import { GradientInitialAvatar, TransactionCard } from "@obsidion/web-ds"

const meta = {
  title: "Rows & Lists/TransactionCard",
  component: TransactionCard,
} satisfies Meta<typeof TransactionCard>

export default meta
type Story = StoryObj<typeof meta>

/* Processing: neutral clock disc, in-progress verb, no timestamp. */

export const WithdrawalProcessing: Story = {
  args: {
    kind: "withdrawal",
    status: "processing",
    title: "Rainbow",
    subLabel: "Sending...",
    amount: "-$31",
  },
}

export const DepositProcessing: Story = {
  args: {
    kind: "deposit",
    status: "processing",
    title: "Metamask",
    subLabel: "Receiving...",
    amount: "+$89.12",
  },
}

export const PaylinkSendProcessing: Story = {
  args: {
    kind: "paylinkSend",
    status: "processing",
    title: "Sent via paylink",
    subLabel: "Preparing...",
    amount: "-$45",
  },
}

/* Completed: type-coloured disc (or contact avatar), counterparty sub-label, timestamp. */

export const WithdrawalCompleted: Story = {
  args: {
    kind: "withdrawal",
    status: "completed",
    title: "Rainbow",
    subLabel: "0x4o88F2...3d6A9f",
    amount: "-$31",
    timestamp: "30 Feb, 22:10",
  },
}

export const ReceiveCompleted: Story = {
  args: {
    kind: "receive",
    status: "completed",
    title: "@niall",
    subLabel: ".zk.money",
    amount: "+$34.87",
    timestamp: "01 Dec, 11:20",
    avatar: <GradientInitialAvatar name="niall" size={44} />,
  },
}

/* Cancelled: muted red struck disc, red struck-through amount. Failed renders as cancelled. */

export const SendCancelled: Story = {
  args: {
    kind: "send",
    status: "cancelled",
    title: "@cyphergirl",
    subLabel: "Cancelled",
    amount: "-$45",
    timestamp: "12 Sep, 08:15",
  },
}

export const WithdrawalCancelled: Story = {
  args: {
    kind: "withdrawal",
    status: "cancelled",
    title: "Rainbow",
    subLabel: "0x4o88F2...3d6A9f",
    amount: "-$31",
    timestamp: "30 Feb, 22:10",
  },
}

/* Active: chip beside the amount, Decline/Send only on items another person initiated. */

export const RequestReceived: Story = {
  args: {
    kind: "send",
    status: "active",
    title: "@cyphergirl",
    subLabel: "27 Feb, 18:00",
    amount: "-$50.25",
    chip: "You owe",
    avatar: <GradientInitialAvatar name="cyphergirl" size={44} />,
    actions: [
      { title: "Decline", actionStyle: "neutral" },
      { title: "Send", actionStyle: "gradient" },
    ],
  },
}

export const RequestSent: Story = {
  args: {
    kind: "receive",
    status: "active",
    title: "@theo",
    subLabel: "27 Feb, 18:00",
    amount: "+$250.00",
    chip: "Owes you",
    avatar: <GradientInitialAvatar name="theo" size={44} />,
    actions: [
      { title: "Cancel", actionStyle: "neutral" },
      { title: "Remind", actionStyle: "gradient" },
    ],
  },
}

export const PaylinkUnclaimed: Story = {
  args: {
    kind: "paylinkSend",
    status: "active",
    title: "Sent via paylink",
    subLabel: "27 Feb, 18:00",
    amount: "-$45",
    chip: "Unclaimed",
    actions: [
      { title: "Cancel", actionStyle: "neutral" },
      { title: "Remind", actionStyle: "gradient" },
    ],
  },
}

export const RequestLinkUnpaid: Story = {
  args: {
    kind: "paylinkRequest",
    status: "active",
    title: "Requested via paylink",
    subLabel: "27 Feb, 18:00",
    amount: "+$50.25",
    chip: "Unpaid",
    actions: [
      { title: "Cancel", actionStyle: "neutral" },
      { title: "Remind", actionStyle: "gradient" },
    ],
  },
}

/** Trailing unread dot — Notifications panel only. */
export const UnreadForNotifications: Story = {
  args: {
    kind: "deposit",
    status: "completed",
    title: "Metamask",
    subLabel: "0x9b7C3d...f2A1e4",
    amount: "+$89.12",
    timestamp: "19 Jan, 06:55",
    unread: true,
  },
}
