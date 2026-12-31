import type { Meta, StoryObj } from "@storybook/react-native"
import { CountBadge } from "./CountBadge"

const meta = {
  title: "Status & Feedback/CountBadge",
  component: CountBadge,
  args: { count: 3 },
} satisfies Meta<typeof CountBadge>

export default meta
type Story = StoryObj<typeof meta>

export const Brand: Story = {}

export const Neutral: Story = { args: { tone: "neutral" } }

export const Wide: Story = { args: { count: 128 } }
