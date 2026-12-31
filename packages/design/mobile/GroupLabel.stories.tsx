import type { Meta, StoryObj } from "@storybook/react-native"
import { GroupLabel } from "./GroupLabel"

const meta = {
  title: "Rows & Lists/GroupLabel",
  component: GroupLabel,
  args: { children: "Today" },
} satisfies Meta<typeof GroupLabel>

export default meta
type Story = StoryObj<typeof meta>

export const Today: Story = {}

export const Yesterday: Story = { args: { children: "Yesterday" } }

export const Counted: Story = { args: { children: "Received", count: 2 } }
