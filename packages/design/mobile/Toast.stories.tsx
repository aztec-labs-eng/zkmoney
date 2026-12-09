import type { Meta, StoryObj } from "@storybook/react-native"
import { Toast } from "./Toast"

const meta = {
  title: "Status & Feedback/Toast",
  component: Toast,
  args: { message: "Asked @cleo-park for $20" },
} satisfies Meta<typeof Toast>

export default meta
type Story = StoryObj<typeof meta>

export const Asked: Story = {}
