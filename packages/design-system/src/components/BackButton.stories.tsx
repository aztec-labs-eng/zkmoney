import type { Meta, StoryObj } from "@storybook/react-vite"
import { BackButton } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/BackButton",
  component: BackButton,
  args: { label: "Back", onClick: () => {} },
} satisfies Meta<typeof BackButton>

export default meta
type Story = StoryObj<typeof meta>

/** Before "Requests from non-contacts", on a desktop and a phone alike (Figma 586:37217, 2637:51110). */
export const Default: Story = {}
