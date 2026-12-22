import type { Meta, StoryObj } from "@storybook/react-vite"
import { ChipButton } from "@obsidion/web-ds"

const meta = {
  title: "Forms/ChipButton",
  component: ChipButton,
  args: { label: "Add", onClick: () => {} },
} satisfies Meta<typeof ChipButton>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const InRow: Story = { args: { onClick: undefined } }

export const Disabled: Story = { args: { disabled: true } }

export const Accent: Story = { args: { label: "Fill in $25.00", tone: "accent" } }
