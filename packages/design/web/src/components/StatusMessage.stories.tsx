import type { Meta, StoryObj } from "@storybook/react-vite"
import { StatusMessage } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/StatusMessage",
  component: StatusMessage,
  decorators: [(Story) => <div style={{ width: 402, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof StatusMessage>

export default meta
type Story = StoryObj<typeof meta>

/** A split's link opened before its publish landed. */
export const AlmostReady: Story = {
  args: {
    lead: "spinner",
    title: "Almost ready",
    body: "This split was just created. It opens here in a few seconds.",
  },
}

/** The same link a minute on, still looking. */
export const NotReady: Story = {
  args: {
    lead: "clock",
    title: "This split isn't ready yet",
    body: "Ask the person who sent it to check it was created, or to send you a new link.",
    checking: "Still checking",
  },
}
