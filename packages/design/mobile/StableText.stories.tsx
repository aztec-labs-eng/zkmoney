import type { Meta, StoryObj } from "@storybook/react-native"
import { StableText } from "./StableText"

const meta = {
  title: "Foundations/StableText",
  component: StableText,
  args: {
    variant: "caption",
    tone: "secondary",
    variants: [
      "Pay anyone via paylink. They'll need a zk.money account to claim.",
      "Pay anyone, no account needed. They claim to zk.money or any ETH address.",
    ],
  },
} satisfies Meta<typeof StableText>

export default meta
type Story = StoryObj<typeof meta>

export const Waiting: Story = {}

export const First: Story = { args: { shown: 0 } }

export const Second: Story = { args: { shown: 1 } }
