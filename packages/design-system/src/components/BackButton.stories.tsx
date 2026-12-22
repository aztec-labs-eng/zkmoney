import type { Meta, StoryObj } from "@storybook/react-vite"
import { BackButton } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/BackButton",
  component: BackButton,
  args: { label: "Back", onClick: () => {} },
} satisfies Meta<typeof BackButton>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}
