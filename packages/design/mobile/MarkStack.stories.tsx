import type { Meta, StoryObj } from "@storybook/react-native"
import { AztecMark } from "./AztecMark"
import { MarkStack } from "./MarkStack"

const held = { art: <AztecMark /> }

const meta = {
  title: "Avatars/MarkStack",
  component: MarkStack,
  args: {
    label: "Aztec, stocks, commodities and more",
    marks: [held, { icon: "buildings" }, { icon: "gold-bars" }],
  },
} satisfies Meta<typeof MarkStack>

export default meta
type Story = StoryObj<typeof meta>

/** One held mark, two coming ones, then the plus. */
export const Held: Story = {}

/** Nothing held: only coming marks. */
export const NothingHeld: Story = {
  args: {
    label: "Stocks, commodities and more",
    marks: [{ icon: "buildings" }, { icon: "gold-bars" }],
  },
}

/** Past four, the stack keeps three and the plus. */
export const Capped: Story = {
  args: { marks: [held, held, { icon: "buildings" }, { icon: "gold-bars" }] },
}
