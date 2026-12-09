import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { IconTile } from "./IconTile"

const meta = {
  title: "Buttons/IconTile",
  component: IconTile,
  args: { icon: "wallet", label: "ether.fi", onPress: action("press") },
} satisfies Meta<typeof IconTile>

export default meta
type Story = StoryObj<typeof meta>

export const Named: Story = {}

export const Address: Story = {
  args: { label: "0x7a3F9c21e84B0d5f6A12c3E9b74D08fA6e21C000", ellipsize: "middle" },
}
