import type { Meta, StoryObj } from "@storybook/react-vite"
import { NotificationRow } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/NotificationRow",
  component: NotificationRow,
  decorators: [
    (Story) => (
      <div style={{ width: 360, background: "var(--surface-dark)", padding: "8px 0" }}>
        <Story />
      </div>
    ),
  ],
  args: {
    icon: "check",
    title: "Paylink expired",
    description: "$20.00 is back in your wallet",
    time: "13 November, 09:00",
    statusLabel: "Unread",
    onOpen: () => {},
    onDismiss: () => {},
    dismissLabel: "Clear",
  },
} satisfies Meta<typeof NotificationRow>

export default meta
type Story = StoryObj<typeof meta>

export const Unread: Story = { args: { status: "unread" } }

export const Read: Story = {}

export const Pending: Story = {
  args: {
    icon: "arrow-up-right",
    title: "Withdrawal in progress",
    description: "$120 · Releasing to Ethereum",
    time: "Today, 17:20",
    status: "pending",
    statusLabel: "In progress",
    onDismiss: undefined,
  },
}

export const LongDescription: Story = {
  args: {
    icon: "alert-triangle",
    title: "Money not sent",
    description:
      "The network undid this withdrawal, so nothing moved. Open it to try again, or contact support if it keeps happening.",
    status: "unread",
  },
}
