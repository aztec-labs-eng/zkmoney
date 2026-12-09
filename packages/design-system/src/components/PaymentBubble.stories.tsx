import type { Meta, StoryObj } from "@storybook/react-vite"
import { DateDivider, PaymentBubble } from "@obsidion/web-ds"

const meta = {
  title: "Payments/PaymentBubble",
  component: PaymentBubble,
} satisfies Meta<typeof PaymentBubble>

export default meta
type Story = StoryObj<typeof meta>

export const YouSent: Story = {
  args: {
    side: "out",
    label: "You sent",
    amount: "$45.00",
    note: "Dinner",
    meta: "18:42",
    onOpen: () => {},
  },
}

export const TheySent: Story = {
  args: {
    side: "in",
    label: "@alex sent you",
    amount: "$34.87",
    note: "Thanks for the tickets",
    meta: "19:05",
  },
}

export const Requested: Story = {
  args: {
    side: "in",
    label: "@alex requested",
    amount: "$50.25",
    note: "Pizza night",
    meta: "11:20 · Unpaid",
    actions: [
      { label: "Decline", onClick: () => {} },
      { label: "Pay $50.25", onClick: () => {}, primary: true },
    ],
  },
}

export const Sending: Story = {
  args: { side: "out", label: "You sent", amount: "$12.00", meta: "Sending…" },
}

export const Failed: Story = {
  args: {
    side: "out",
    label: "You sent",
    amount: "$120.00",
    note: "Rent share",
    meta: "Failed · 20:10",
    metaTone: "error",
    struck: true,
  },
}

export const Thread: Story = {
  args: { side: "out", label: "", amount: "", meta: "" },
  render: () => (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, width: 520 }}>
      <DateDivider label="27 November" />
      <PaymentBubble side="in" label="Deposit from Rainbow" amount="+$89.12" meta="06:55" />
      <DateDivider label="Today" />
      <PaymentBubble side="out" label="Withdrawal to Rainbow" amount="$31.00" meta="09:12" />
    </div>
  ),
}
