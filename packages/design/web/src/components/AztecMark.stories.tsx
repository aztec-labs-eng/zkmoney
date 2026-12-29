import type { Meta, StoryObj } from "@storybook/react-vite"
import { AztecMark } from "@obsidion/web-ds"

const meta = {
  title: "Avatars/AztecMark",
  component: AztecMark,
} satisfies Meta<typeof AztecMark>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Large: Story = { args: { size: 96 } }
