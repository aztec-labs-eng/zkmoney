import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { Avatar } from "./Avatar"
import { size } from "./tokens"

const meta = {
  title: "Avatars/Avatar",
  component: Avatar,
  args: { name: "@ada" },
} satisfies Meta<typeof Avatar>

export default meta
type Story = StoryObj<typeof meta>

export const Tag: Story = {}

export const Other: Story = { args: { name: "Bo" } }

export const Large: Story = { args: { name: "@alice", size: size.resultMark } }

/** A renamed contact shows their new name's initial. */
export const Renamed: Story = { args: { name: "Ada Lovelace" } }

/** The top bar's menu button, on the account's own initial. */
export const Button: Story = {
  args: { name: "@maya", size: size.iconButton, label: "Open menu", onPress: action("press") },
}
