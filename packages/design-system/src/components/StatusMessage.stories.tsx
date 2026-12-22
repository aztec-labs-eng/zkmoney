import type { Meta, StoryObj } from "@storybook/react-vite"
import { StatusMessage } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/StatusMessage",
  component: StatusMessage,
  decorators: [(Story) => <div style={{ width: 402, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof StatusMessage>

export default meta
type Story = StoryObj<typeof meta>

export const AlmostReady: Story = {
  args: {
    lead: "spinner",
    title: "Almost ready",
    body: "This split was just created. It opens here in a few seconds.",
  },
}

export const NotReady: Story = {
  args: {
    lead: "clock",
    title: "This split isn't ready yet",
    body: "Ask the person who sent it to check it was created, or to send you a new link.",
    checking: "Still checking",
  },
}
