import type { Meta, StoryObj } from "@storybook/react-vite"
import { ChipButton } from "@obsidion/web-ds"

const meta = {
  title: "Forms/ChipButton",
  component: ChipButton,
  args: { label: "Add", onClick: () => {} },
} satisfies Meta<typeof ChipButton>

export default meta
type Story = StoryObj<typeof meta>

/** After an input, as "Add a name or @tag". */
export const Default: Story = {}

/** Inside a row that is the button, as a contact to add. */
export const InRow: Story = { args: { onClick: undefined } }

export const Disabled: Story = { args: { disabled: true } }

/** Indigo, as the Fill in under a split's amount. */
export const Accent: Story = { args: { label: "Fill in $25.00", tone: "accent" } }
