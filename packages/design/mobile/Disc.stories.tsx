import type { Meta, StoryObj } from "@storybook/react-native"
import { Disc } from "./Disc"
import { size } from "./tokens"

const meta = {
  title: "Avatars/Disc",
  component: Disc,
} satisfies Meta<typeof Disc>

export default meta
type Story = StoryObj<typeof meta>

export const Mark: Story = { args: { icon: "link" } }

export const Avatar: Story = { args: { letter: "a", tone: "control", size: size.avatar } }

export const Done: Story = { args: { icon: "check", size: size.resultMark } }

export const SearchMark: Story = {
  args: { icon: "user-follow", tone: "control", size: size.avatar },
}

export const Warn: Story = { args: { icon: "alert", tone: "warn", size: size.rowMark } }

export const Bad: Story = { args: { icon: "alert", tone: "bad", size: size.rowMark } }

export const Good: Story = { args: { icon: "check", tone: "good", size: size.rowMark } }

export const Failed: Story = {
  args: { icon: "arrow-up-right", tone: "control", size: size.outcomeMark, badge: "failed" },
}
