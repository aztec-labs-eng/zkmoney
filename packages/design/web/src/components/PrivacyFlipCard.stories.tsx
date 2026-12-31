import type { Meta, StoryObj } from "@storybook/react-vite"
import { PrivacyFlipCard } from "@obsidion/web-ds"

const meta = {
  title: "Payments/PrivacyFlipCard",
  component: PrivacyFlipCard,
  decorators: [(Story) => <div style={{ width: 370 }}>{Story()}</div>],
} satisfies Meta<typeof PrivacyFlipCard>

export default meta
type Story = StoryObj<typeof meta>

export const Flipping: Story = {
  args: {
    amount: "$1,359",
    cents: ".15",
    mineLabel: "You see",
    publicLabel: "The blockchain sees",
  },
}

export const WholeAmount: Story = {
  args: {
    amount: "$155",
    mineLabel: "You see",
    publicLabel: "The blockchain sees",
  },
}
