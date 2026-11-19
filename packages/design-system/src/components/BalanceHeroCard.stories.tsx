import type { Meta, StoryObj } from "@storybook/react-vite"
import { BalanceHeroCard } from "@obsidion/web-ds"

const actions = [
  { title: "Deposit", icon: "arrow-down-line" },
  { title: "Send", icon: "arrow-right-up-line" },
  { title: "Move", icon: "arrow-left-right-fill" },
  { title: "Withdraw", icon: "expand-right-line" },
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

const buttons = [
  { label: "New payment", tone: "brand" as const, onClick: () => {} },
  { label: "Add funds", onClick: () => {} },
]

/** Version D's Wallet: no card, the main pair under the amount. */
export const Buttons: Story = { args: { amount: "$4,820", fraction: ".1518", buttons } }

/** The pair at phone width, half the column each. */
export const ButtonsPhone: Story = {
  args: Buttons.args,
  decorators: [(Story) => <div style={{ width: 370 }}>{Story()}</div>],
}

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
      { title: "Add funds", icon: "arrow-down-line" },
      { title: "Move to Wallet", icon: "arrow-left-right-fill" },
    ],
  },
}
