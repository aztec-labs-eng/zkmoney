import type { Meta, StoryObj } from "@storybook/react-vite"
import { AztecMark, ComingSoonCard, MarkStack, PrimaryGradientButton } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/ComingSoonCard",
  component: ComingSoonCard,
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof ComingSoonCard>

export default meta
type Story = StoryObj<typeof meta>

export const Invest: Story = {
  args: {
    icon: "coins",
    title: "Invest is coming soon",
    body: "Buy ether, bitcoin and gold, straight from your wallet.",
  },
}

export const Pots: Story = {
  args: {
    icon: "safe-line",
    title: "Pots are coming soon",
    body: "Set money aside for a goal and watch it grow.",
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

/** Investments' More coming soon with no mailing list: no card, and what is coming. */
export const Plain: Story = {
  args: {
    icon: "plus",
    plain: true,
    art: (
      <MarkStack
        label="Aztec, stocks, commodities and more"
        marks={[{ art: <AztecMark /> }, { icon: "buildings" }, { icon: "gold-bars" }]}
      />
    ),
    title: "More coming soon",
    body: "Stocks, commodities and more are on their way to Investments.",
  },
}

/** Investments' More coming soon: no card, the stack of what is coming, and the mailing list. */
export const PlainWithMailingList: Story = {
  args: {
    ...Plain.args,
    body: "Join our mailing list to get priority access to new features.",
    action: (
      <div style={{ width: 220 }}>
        <PrimaryGradientButton title="Join waitlist" href="https://example.com" />
      </div>
    ),
  },
}
