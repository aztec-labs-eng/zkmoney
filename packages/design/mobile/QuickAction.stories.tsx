import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { QuickAction } from "./QuickAction"

const meta = {
  title: "Buttons/QuickAction",
  component: QuickAction,
  args: { icon: "arrow-down", label: "Receive", onPress: action("press") },
} satisfies Meta<typeof QuickAction>

export default meta
type Story = StoryObj<typeof meta>

export const Receive: Story = {}

export const Send: Story = { args: { icon: "send", label: "Send" } }
