import type { Meta, StoryObj } from "@storybook/react-vite"
import { ComingSoonCard, PrimaryGradientButton } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/ComingSoonCard",
  component: ComingSoonCard,
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof ComingSoonCard>

export default meta
type Story = StoryObj<typeof meta>

export const Invest: Story = {
  args: {
    icon: "coins-line",
    title: "Invest is coming soon",
    body: "Buy ether, bitcoin and gold privately, straight from your Wallet.",
  },
}

export const Pots: Story = {
  args: {
    icon: "safe-line",
    title: "Pots are coming soon",
    body: "Set funds aside for a goal and watch them grow.",
  },
}

export const WithAction: Story = {
  args: {
    ...Invest.args,
    action: (
      <div style={{ width: 180 }}>
        <PrimaryGradientButton title="Notify me" />
      </div>
    ),
  },
}
