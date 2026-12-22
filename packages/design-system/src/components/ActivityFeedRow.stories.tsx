import type { Meta, StoryObj } from "@storybook/react-vite"
import {
  ActivityFeedRow,
  ActivityFeedSkeleton,
  RowGroup,
  SectionHeader,
} from "@obsidion/web-ds"

const meta = {
  title: "Rows & Lists/ActivityFeedRow",
  component: ActivityFeedRow,
} satisfies Meta<typeof ActivityFeedRow>

export default meta
type Story = StoryObj<typeof meta>

export const Sent: Story = {
  args: {
    title: "Paylink",
    subtitle: "11:58",
    amount: "-$1,000.02",
    icon: "arrow-up-right",
  },
}

export const Sending: Story = {
  args: {
    title: "@cyphergirl",
    subtitle: "Sending…",
    amount: "-$45.00",
    amountTone: "muted",
    icon: "arrow-up-right",
    badge: "progress",
    badgeLabel: "In progress",
  },
}

export const Received: Story = {
  args: {
    title: "Paylink",
    subtitle: "11:20",
    amount: "+$34.65",
    amountTone: "in",
    icon: "arrow-down-left",
  },
}

export const Move: Story = {
  args: {
    title: "USDS vault",
    subtitle: "Moving from Wallet · About 25 min left",
    amount: "$2,000.00",
    icon: "arrow-up-right",
    badge: "progress",
  },
}

export const Failed: Story = {
  args: {
    title: "@nightowl",
    subtitle: "Failed · 09:12",
    amount: "-$120.00",
    amountTone: "failed",
    icon: "arrow-up-right",
    badge: "failed",
    badgeLabel: "Failed",
  },
}

export const WithAction: Story = {
  args: {
    title: "Ethereum",
    subtitle: "Taking longer than usual",
    amount: "-$75.00",
    amountTone: "muted",
    icon: "arrow-line-right",
    badge: "progress",
    actions: [{ title: "Finalize manually", actionStyle: "gradient" }],
  },
}

export const SweepNeeded: Story = {
  args: {
    title: "Ethereum",
    subtitle: "Sweep needed · 0x8d2F…41c9 · 09:30",
    amount: "+$120.00",
    amountTone: "in",
    icon: "arrow-down",
    badge: "waiting",
    badgeLabel: "Sweep needed",
    trailingActions: [{ title: "Sweep", actionStyle: "gradient" }],
  },
}

export const TwoActions: Story = {
  args: {
    title: "Paylink",
    subtitle: "Not claimed yet · 11:02",
    amount: "-$1,000.02",
    icon: "arrow-up-right",
    trailingActions: [
      { title: "Copy link", actionStyle: "gradient" },
      { title: "Cancel link", actionStyle: "neutral" },
    ],
  },
}

export const PaylinkActions: Story = {
  args: {
    title: "Paylink",
    subtitle: "Unclaimed · 12 Nov, 10:24",
    amount: "$25.00",
    icon: "link",
    badge: "waiting",
    badgeLabel: "Unclaimed",
    trailingActions: [
      { title: "Cancel link", actionStyle: "neutral" },
      { title: "Copy link", actionStyle: "gradient" },
    ],
  },
}

export const Leaving: Story = {
  args: {
    ...(PaylinkActions.args as Story["args"]),
    title: "Dinner",
    subtitle: "Unpaid · 12 Nov, 10:24",
    leaving: "later",
  },
}

export const LeavingHeld: Story = {
  args: { ...(Leaving.args as Story["args"]), leaving: "held" },
}

export const SweepNeededPhone: Story = {
  args: {
    ...(SweepNeeded.args as Story["args"]),
    trailingActions: undefined,
    actions: [{ title: "Sweep", actionStyle: "gradient" }],
  },
}

export const Grouped: Story = {
  args: Sent.args as Story["args"],
  render: () => (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 820 }}>
      <section>
        <SectionHeader title="Today" tone="muted" as="h3" />
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <ActivityFeedRow {...(Sending.args as Story["args"])} />
          <ActivityFeedRow {...(Sent.args as Story["args"])} />
        </div>
      </section>
      <section>
        <SectionHeader title="30 November" tone="muted" as="h3" />
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <ActivityFeedRow {...(Received.args as Story["args"])} />
          <ActivityFeedRow {...(Failed.args as Story["args"])} />
        </div>
      </section>
    </div>
  ),
}

export const Loading: Story = {
  args: { title: "", subtitle: "", amount: "" },
  render: () => <ActivityFeedSkeleton rows={4} />,
}

export const OneCard: Story = {
  args: { title: "Deposit", subtitle: "Arriving around 16:35", amount: "+0.50 ETH" },
  render: () => (
    <RowGroup>
      <ActivityFeedRow
        title="Deposit"
        subtitle="Arriving around 16:35"
        amount="+0.50 ETH"
        amountTone="muted"
        amountDetail="$1,712.40"
        icon="arrow-down"
        badge="progress"
        badgeLabel="In progress"
        onClick={() => undefined}
      />
      <ActivityFeedRow
        title="Withdraw"
        subtitle="12 Dec 2026"
        amount="−0.30 ETH"
        amountDetail="$1,008.27"
        icon="arrow-up-right"
        onClick={() => undefined}
      />
      <ActivityFeedRow
        title="Deposit"
        subtitle="8 Dec 2026"
        amount="+0.20 ETH"
        amountTone="in"
        amountDetail="$668.54"
        icon="arrow-down"
        onClick={() => undefined}
      />
    </RowGroup>
  ),
}
