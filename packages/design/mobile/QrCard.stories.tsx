import type { Meta, StoryObj } from "@storybook/react-native"
import { QrCard } from "./QrCard"

const meta = {
  title: "Payments/QrCard",
  component: QrCard,
  args: {
    value: "https://zk.money/r/alice?amount=5",
    label: "Your pay code",
    title: "Scan or share",
    lead: "Pay from zk.money or any Ethereum wallet",
  },
} satisfies Meta<typeof QrCard>

export default meta
type Story = StoryObj<typeof meta>

export const Ready: Story = {}

export const Changing: Story = { args: { busy: true } }

export const Waiting: Story = { args: { value: undefined } }
