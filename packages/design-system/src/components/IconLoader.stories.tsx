import type { Meta, StoryObj } from "@storybook/react-vite"
import { IconLoader } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/IconLoader",
  component: IconLoader,
} satisfies Meta<typeof IconLoader>

export default meta
type Story = StoryObj<typeof meta>

export const Passkey: Story = {
  args: { icon: "key", size: 72 },
}

export const Small: Story = {
  args: { icon: "key", size: 48 },
}
