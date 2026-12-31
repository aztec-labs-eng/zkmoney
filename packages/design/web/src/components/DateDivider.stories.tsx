import type { Meta, StoryObj } from "@storybook/react-vite"
import { DateDivider } from "@obsidion/web-ds"

const meta = {
  title: "Payments/DateDivider",
  component: DateDivider,
} satisfies Meta<typeof DateDivider>

export default meta
type Story = StoryObj<typeof meta>

export const Today: Story = { args: { label: "Today" } }

export const Date: Story = { args: { label: "27 November" } }
