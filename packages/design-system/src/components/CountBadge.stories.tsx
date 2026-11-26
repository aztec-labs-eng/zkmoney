import type { Meta, StoryObj } from "@storybook/react-vite"
import { CountBadge } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/CountBadge",
  component: CountBadge,
} satisfies Meta<typeof CountBadge>

export default meta
type Story = StoryObj<typeof meta>

export const Single: Story = { args: { count: 3, label: "3 requests" } }

export const TwoDigits: Story = { args: { count: 12, label: "12 requests" } }

/** The 11px capsule inside a pill, as "Filters 3". */
export const Small: Story = { args: { count: 3, label: "3 filters", size: "sm" } }

export const Neutral: Story = {
  args: { count: 2, label: "2 received", size: "sm", tone: "neutral" },
}

/** A count that reads as words, as the notification panel's "3 new". */
export const WithText: Story = { args: { count: 3, text: "3 new" } }

/** The notification panel's count, on the brand gradient (Figma 2685:43542). */
export const Gradient: Story = { args: { count: 4, text: "4 new", tone: "gradient" } }
