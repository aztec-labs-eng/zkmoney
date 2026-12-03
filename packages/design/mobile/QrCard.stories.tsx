import type { Meta, StoryObj } from "@storybook/react-native"
import { QrCard } from "./QrCard"

const meta = {
  title: "Payments/QrCard",
  component: QrCard,
  args: {
    value: "https://zk.money/r/alice?amount=5",
    label: "Your pay code",
    title: "Scan to pay",
    lead: "Share your QR code or a link, and anyone can pay you.",
  },
} satisfies Meta<typeof QrCard>

export default meta
type Story = StoryObj<typeof meta>

export const Ready: Story = {}

export const Changing: Story = { args: { busy: true } }

export const Waiting: Story = { args: { value: undefined } }

export const Failed: Story = {
  args: {
    failed: true,
    title: "Request link not ready",
    lead: "No money has moved. Try again to get a new link.",
  },
}
