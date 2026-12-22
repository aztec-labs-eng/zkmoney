import type { Meta, StoryObj } from "@storybook/react-vite"
import { ClearButton } from "@obsidion/web-ds"

const meta = {
  title: "Forms/ClearButton",
  component: ClearButton,
  args: { label: "Clear search", onClick: () => {} },
} satisfies Meta<typeof ClearButton>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Small: Story = { args: { size: 14 } }

export const Edit: Story = { args: { label: "Edit Revolut", icon: "edit-box-line" } }
