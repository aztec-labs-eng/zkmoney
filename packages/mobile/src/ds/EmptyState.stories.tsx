import type { Meta, StoryObj } from "@storybook/react-native"
import { EmptyState } from "./EmptyState"

const meta = {
  title: "Status & Feedback/EmptyState",
  component: EmptyState,
  args: {
    art: "contacts",
    title: "No contacts yet",
    body: "Add contacts by searching for your friends @tags",
  },
} satisfies Meta<typeof EmptyState>

export default meta
type Story = StoryObj<typeof meta>

export const Contacts: Story = {}

export const Chat: Story = {
  args: { art: "chat", title: "No transactions yet", body: "Send funds" },
}
