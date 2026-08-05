import type { Meta, StoryObj } from "@storybook/react-vite"
import { ProgressBar } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/ProgressBar",
  component: ProgressBar,
} satisfies Meta<typeof ProgressBar>

export default meta
type Story = StoryObj<typeof meta>

export const Basic: Story = {
  args: { value: 0.45 },
}

export const Labeled: Story = {
  args: {
    value: 0.66,
    label: "Scanning v5",
    sublabel: "2 of 3 networks",
  },
}

export const Indeterminate: Story = {
  args: {
    indeterminate: true,
    label: "Proving in browser",
  },
}

export const AmberWarning: Story = {
  args: {
    value: 0.25,
    tone: "amber",
    label: "Refunding batches",
    sublabel: "1 of 4",
  },
}
