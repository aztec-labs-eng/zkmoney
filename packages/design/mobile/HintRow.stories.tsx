import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { HintRow } from "./HintRow"

const meta = {
  title: "Status & Feedback/HintRow",
  component: HintRow,
  args: { label: "What is a paylink?", action: "Open", onPress: action("press") },
} satisfies Meta<typeof HintRow>

export default meta
type Story = StoryObj<typeof meta>

export const Paylink: Story = {}
