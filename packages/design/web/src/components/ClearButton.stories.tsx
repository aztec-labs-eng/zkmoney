import type { Meta, StoryObj } from "@storybook/react-vite"
import { ClearButton } from "@obsidion/web-ds"

const meta = {
  title: "Forms/ClearButton",
  component: ClearButton,
  args: { label: "Clear search", onClick: () => {} },
} satisfies Meta<typeof ClearButton>

export default meta
type Story = StoryObj<typeof meta>

/** At a row's end, as a payee's remove. */
export const Default: Story = {}

/** Smaller, inside a search field. */
export const Small: Story = { args: { size: 14 } }

/** A row's edit, as beside a saved way to pay. */
export const Edit: Story = { args: { label: "Edit Revolut", icon: "edit-box-line" } }
