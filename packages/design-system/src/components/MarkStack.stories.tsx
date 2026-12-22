import type { Meta, StoryObj } from "@storybook/react-vite"
import { AztecMark, ComingSoonCard, MarkStack } from "@obsidion/web-ds"

const meta = {
  title: "Cards/MarkStack",
  component: MarkStack,
} satisfies Meta<typeof MarkStack>

export default meta
type Story = StoryObj<typeof meta>

const held = <AztecMark />

export const Held: Story = {
  args: {
    label: "Aztec, stocks, commodities and more",
    marks: [{ art: held }, { icon: "buildings" }, { icon: "gold-bars" }],
  },
}

export const NothingHeld: Story = {
  args: {
    label: "Stocks, commodities and more",
    marks: [{ icon: "buildings" }, { icon: "gold-bars" }],
  },
}

export const Capped: Story = {
  args: {
    label: "More",
    marks: [{ art: held }, { art: held }, { icon: "buildings" }, { icon: "gold-bars" }],
  },
}

export const InACard: Story = {
  args: Held.args,
  render: (args) => (
    <ComingSoonCard icon="coins" art={<MarkStack {...args} />} title="More coming soon" />
  ),
}
