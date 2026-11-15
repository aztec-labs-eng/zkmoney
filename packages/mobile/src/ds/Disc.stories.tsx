import type { Meta, StoryObj } from "@storybook/react-native"
import { Disc } from "./Disc"

const meta = {
  title: "Avatars/Disc",
  component: Disc,
} satisfies Meta<typeof Disc>

export default meta
type Story = StoryObj<typeof meta>

export const Mark: Story = { args: { icon: "link" } }

export const Avatar: Story = { args: { letter: "a", tone: "avatar", size: 44 } }

export const Done: Story = { args: { icon: "check", size: 64 } }
