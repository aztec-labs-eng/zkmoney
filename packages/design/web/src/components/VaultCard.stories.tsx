import type { Meta, StoryObj } from "@storybook/react-vite"
import { ComingSoonPill, RatePill, Shimmer, SkeletonBlock, VaultCard } from "@obsidion/web-ds"

const coin = (color: string) => (
  <svg width={40} height={40} viewBox="0 0 40 40" aria-hidden="true">
    <circle cx={20} cy={20} r={20} fill={color} />
  </svg>
)

const meta = {
  title: "Cards/VaultCard",
  component: VaultCard,
  args: {
    icon: coin("#f7a33e"),
    title: "USDS",
    subtitle: "Sky Savings Rate",
    rate: <RatePill size="sm" label="3.8% APY" />,
    value: "$550.00",
    note: "+$11.20 earned so far",
    noteTone: "positive",
    onClick: () => {},
  },
  decorators: [(Story) => <div style={{ width: 404, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof VaultCard>

export default meta
type Story = StoryObj<typeof meta>

export const Earning: Story = {}

/** A vault just added, with nothing in it yet. */
export const Empty: Story = {
  args: {
    icon: coin("#2775ca"),
    title: "USDC",
    badge: <ComingSoonPill size="sm" label="New" />,
    subtitle: "Steakhouse Prime on Morpho",
    rate: <RatePill size="sm" label="6.5% APY" />,
    value: "$0.00",
    note: "No funds here yet",
    noteTone: "muted",
  },
}

/** A worth that may still change: it shimmers and is marked busy. */
export const Busy: Story = {
  args: { valueBusy: true },
}

/** A worth not known yet: a shimmering placeholder stands in for it, with no note. */
export const Unknown: Story = {
  args: { value: undefined, valueBusy: true, note: undefined },
}

/** While the vault is read: blocks in the coin's, the name's, the rate name's and the worth's places. */
export const Loading: Story = {
  decorators: [
    (Story) => (
      <Shimmer active>
        <Story />
      </Shimmer>
    ),
  ],
  args: {
    icon: <SkeletonBlock width={40} height={40} radius={20} />,
    title: <SkeletonBlock width={56} height={19} />,
    subtitle: <SkeletonBlock width={140} height={17} />,
    rate: undefined,
    value: <SkeletonBlock width={140} height={38} />,
    note: undefined,
    onClick: undefined,
  },
}

/** A long rate name at phone width wraps onto a second line rather than being cut off. */
export const LongName: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 354 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    ...Empty.args,
    subtitle: "Steakhouse Prime on Morpho",
  },
}

/** Two side by side, as "Vaults" on desktop. */
export const Pair: Story = {
  decorators: [
    (Story) => (
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, width: 820 }}>
        {Story()}
        <VaultCard
          icon={coin("#2775ca")}
          title="USDC"
          badge={<ComingSoonPill size="sm" label="New" />}
          subtitle="Steakhouse Prime on Morpho"
          rate={<RatePill size="sm" label="6.5% APY" />}
          value="$0.00"
          note="No funds here yet"
          onClick={() => {}}
        />
      </div>
    ),
  ],
}
