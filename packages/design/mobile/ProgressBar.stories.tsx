import type { Meta, StoryObj } from "@storybook/react-native"
import { ProgressBar } from "./ProgressBar"

const meta = {
  title: "Status & Feedback/ProgressBar",
  component: ProgressBar,
  args: { value: 0.5 },
} satisfies Meta<typeof ProgressBar>

export default meta
type Story = StoryObj<typeof meta>

export const Determinate: Story = {}

export const Indeterminate: Story = { args: { value: 0.75, indeterminate: true } }

export const Slow: Story = { args: { value: 0.3, tone: "warn" } }

export const Failed: Story = { args: { value: 0.6, tone: "bad" } }
