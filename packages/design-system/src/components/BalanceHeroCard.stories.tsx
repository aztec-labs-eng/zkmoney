import type { Meta, StoryObj } from "@storybook/react-vite"
import { BalanceHeroCard } from "@obsidion/web-ds"

const actions = [
  { title: "Deposit", icon: "arrow-down" },
  { title: "Send", icon: "arrow-up-right" },
  { title: "Move", icon: "arrows-left-right" },
  { title: "Withdraw", icon: "arrow-line-right" },
]

const meta = {
  title: "Payments/BalanceHeroCard",
  component: BalanceHeroCard,
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof BalanceHeroCard>

export default meta
type Story = StoryObj<typeof meta>

export const Portfolio: Story = {
  args: { amount: "$17,226", fraction: ".9552", caption: "Across Wallet and Savings", actions },
}

/** No figure yet: a shimmering placeholder the amount's size. */
export const Loading: Story = { args: { ...Portfolio.args, loading: true } }

/** Syncing: the last known amount, shimmering and marked busy. */
export const Syncing: Story = { args: { ...Portfolio.args, busy: true } }

/** At phone width the tiles move under the amount. */
export const Phone: Story = {
  args: Portfolio.args,
  decorators: [(Story) => <div style={{ width: 370 }}>{Story()}</div>],
}

/** Savings: the earning line in green, and three actions. */
export const Earning: Story = {
  args: {
    amount: "$12,406",
    fraction: ".8034",
    caption: "Earning 4.5% · +$42.18 earned",
    captionTone: "positive",
    actions: [
      { title: "Add funds", icon: "arrow-down" },
      { title: "Move to Wallet", icon: "arrows-left-right" },
    ],
  },
}
