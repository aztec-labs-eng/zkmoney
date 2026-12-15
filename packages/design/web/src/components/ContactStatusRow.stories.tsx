import type { Meta, StoryObj } from "@storybook/react-vite"
import { ContactStatusRow, GradientSpinner, IconCircle } from "@obsidion/web-ds"

const meta = {
  title: "Rows & Lists/ContactStatusRow",
  component: ContactStatusRow,
} satisfies Meta<typeof ContactStatusRow>

export default meta
type Story = StoryObj<typeof meta>

export const LookingUp: Story = {
  args: { leading: <GradientSpinner size={24} />, title: "Looking up…", muted: true },
}

export const NoOneFound: Story = {
  args: {
    leading: <IconCircle name="user-unfollow" size={40} glyphSize={20} />,
    title: "No one found",
    subtitle: "Type the full @tag to find someone new.",
  },
}
