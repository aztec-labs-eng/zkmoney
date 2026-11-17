import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { NoticeRow } from "./NoticeRow"

const meta = {
  title: "Status & Feedback/NoticeRow",
  component: NoticeRow,
  args: { label: "Not in your contacts", action: "Add contact", onPress: action("press") },
} satisfies Meta<typeof NoticeRow>

export default meta
type Story = StoryObj<typeof meta>

export const NotSaved: Story = {}

export const Adding: Story = { args: { action: "Adding…", disabled: true } }
