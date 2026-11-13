import type { Meta, StoryObj } from "@storybook/react-vite"
import { PillButton } from "@obsidion/web-ds"

const meta = {
  title: "Buttons/PillButton",
  component: PillButton,
} satisfies Meta<typeof PillButton>

export default meta
type Story = StoryObj<typeof meta>

export const ViewAll: Story = {
  args: { label: "View all", trailingIcon: "arrow-right-s-line", onClick: () => {} },
}

export const LeadingIcon: Story = {
  args: { label: "New request", icon: "add-large-line", onClick: () => {} },
}

export const Plain: Story = { args: { label: "Add contact", onClick: () => {} } }
