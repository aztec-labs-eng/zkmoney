import type { Meta, StoryObj } from "@storybook/react-vite"
import { ComingSoonCard, MarkStack } from "@obsidion/web-ds"

const meta = {
  title: "Cards/MarkStack",
  component: MarkStack,
} satisfies Meta<typeof MarkStack>

export default meta
type Story = StoryObj<typeof meta>

const held = (
  <span
    style={{ display: "block", width: 64, height: 64, borderRadius: 32, background: "#627eea" }}
  />
)

/** One held mark, two coming ones, then the plus. */
export const Held: Story = {
  args: {
    label: "Ether, stocks, commodities and more",
    marks: [{ art: held }, { icon: "building-line" }, { icon: "gold-bars" }],
  },
}

/** Nothing held: only coming marks. */
export const NothingHeld: Story = {
  args: {
    label: "Stocks, commodities and more",
    marks: [{ icon: "building-line" }, { icon: "gold-bars" }],
  },
}

/** Past four, the stack keeps three and the plus. */
export const Capped: Story = {
  args: {
    label: "More",
    marks: [{ art: held }, { art: held }, { icon: "building-line" }, { icon: "gold-bars" }],
  },
}

/** In a ComingSoonCard's art. */
export const InACard: Story = {
  args: Held.args,
  render: (args) => (
    <ComingSoonCard icon="coins-line" art={<MarkStack {...args} />} title="More coming soon" />
  ),
}
