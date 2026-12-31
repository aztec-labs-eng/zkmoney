import type { Meta, StoryObj } from "@storybook/react-native"
import { Pill } from "./Pill"

const meta = {
  title: "Status & Feedback/Pill",
  component: Pill,
  args: { label: "USD" },
} satisfies Meta<typeof Pill>

export default meta
type Story = StoryObj<typeof meta>

export const Currency: Story = {}

export const Count: Story = { args: { label: "3 new", tone: "brand" } }
