import type { Meta, StoryObj } from "@storybook/react-vite"
import { ActivityFeedRow, RowGroup } from "@obsidion/web-ds"

const meta = {
  title: "Rows & Lists/RowGroup",
  component: RowGroup,
} satisfies Meta<typeof RowGroup>

export default meta
type Story = StoryObj<typeof meta>

/** A day of activity, as Paper p-D-0 224A-4 groups it. */
export const Day: Story = {
  args: {
    ariaLabel: "Today",
    children: (
      <>
        <ActivityFeedRow
          title="@cyphergirl"
          subtitle="Sending · Today, 14:20"
          amount="-$45.00"
          icon="arrow-up-right"
          badge="progress"
          badgeLabel="In progress"
          onClick={() => {}}
        />
        <ActivityFeedRow
          title="@niall"
          subtitle="Received · Today, 09:30"
          amount="+$34.87"
          amountTone="in"
          icon="arrow-down-left"
          onClick={() => {}}
        />
        <ActivityFeedRow
          title="To Savings"
          subtitle="Needs recovery · 28 Nov 2026"
          amount="-$2,000.00"
          icon="arrow-up-right"
          badge="recovery"
          badgeLabel="Needs recovery"
          onClick={() => {}}
        />
      </>
    ),
  },
}
