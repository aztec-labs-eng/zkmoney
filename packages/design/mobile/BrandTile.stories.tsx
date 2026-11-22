import type { Meta, StoryObj } from "@storybook/react-native"
import { BrandTile } from "./BrandTile"
import { size } from "./tokens"

const meta = {
  title: "Foundations/BrandTile",
  component: BrandTile,
  args: { size: size.iconButton },
} satisfies Meta<typeof BrandTile>

export default meta
type Story = StoryObj<typeof meta>

/** On a first launch, it stands in the top bar where the account's avatar goes. */
export const TopBar: Story = {}

export const SheetMark: Story = { args: { size: 56 } }
