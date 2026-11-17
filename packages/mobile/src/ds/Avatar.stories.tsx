import type { Meta, StoryObj } from "@storybook/react-native"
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

/** A renamed contact keeps their tag's colors. */
export const Renamed: Story = { args: { name: "Ada Lovelace", colorKey: "ada" } }
