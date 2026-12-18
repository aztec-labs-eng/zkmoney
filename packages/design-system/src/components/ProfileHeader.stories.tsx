import type { Meta, StoryObj } from "@storybook/react-vite"
import { ProfileHeader } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/ProfileHeader",
  component: ProfileHeader,
} satisfies Meta<typeof ProfileHeader>

export default meta
type Story = StoryObj<typeof meta>

export const WithActions: Story = {
  args: {
    name: "alex",
    domain: ".zk.money",
    subtitle: "Private by default",
    actions: [
      { label: "Your code", icon: "qr-code", onClick: () => {} },
      { label: "Share link", icon: "arrow-square-out", onClick: () => {} },
    ],
  },
}

export const IdentityOnly: Story = {
  args: { name: "alex", domain: ".zk.money", subtitle: "Private by default" },
}
