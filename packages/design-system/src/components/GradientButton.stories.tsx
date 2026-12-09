import type { Meta, StoryObj } from "@storybook/react-vite"
import {
  ActivityFeedRow,
  PillButton,
  PrimaryGradientButton,
  TopNavIconButton,
} from "@obsidion/web-ds"

const meta = {
  title: "Foundations/Gradient button",
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const noop = () => {}

/** Each keeps its own shape and size; the brand fill is one class, `zkm-gradient-button`. */
export const OneFill: Story = {
  render: () => (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, width: 560 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <PillButton label="Decline" size="md" onClick={noop} />
        <PillButton label="View" size="md" tone="brand" onClick={noop} />
        <TopNavIconButton icon="user" variant="brand" ariaLabel="Account" onClick={noop} />
      </div>
      <ActivityFeedRow
        title="Bo"
        subtitle="Requested · Today, 10:19"
        amount="$24.00"
        icon="arrow-up-line"
        trailingActions={[
          { title: "Decline", onClick: noop },
          { title: "View", actionStyle: "gradient", onClick: noop },
        ]}
        trailingActionsPlacement="afterAmount"
      />
      <PrimaryGradientButton title="Send" onClick={noop} />
    </div>
  ),
}
