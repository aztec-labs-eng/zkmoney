import type { Meta, StoryObj } from "@storybook/react-vite"
import { EmptyState } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/EmptyState",
  component: EmptyState,
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof EmptyState>

export default meta
type Story = StoryObj<typeof meta>

/** Requests with nothing on either side (Figma 3297:4714). */
export const NoRequests: Story = {
  args: {
    icon: "arrow-up-down-line",
    title: "No requests yet",
    body: "When you ask someone for funds, the request stays here until they pay you.",
  },
}

/** One side of Requests empty: the message alone. */
export const OneLine: Story = {
  args: {
    icon: "arrow-up-down-line",
    body: "No requests waiting to be paid.",
  },
}
