import type { Meta, StoryObj } from "@storybook/react-vite"
import { ContactAvatar, IdentityPill } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/IdentityPill",
  component: IdentityPill,
} satisfies Meta<typeof IdentityPill>

export default meta
type Story = StoryObj<typeof meta>

export const Friend: Story = {
  args: {
    avatar: <ContactAvatar kind="friend" name="alex" size={36} />,
    name: "@alex",
    badge: "zk.money friend",
    subtitle: "alex.zk.money",
  },
}

export const ExternalWallet: Story = {
  args: {
    avatar: <ContactAvatar kind="wallet" name="Rainbow" size={36} />,
    name: "Rainbow",
    badge: "External wallet",
    subtitle: "0x5c1A…7e02",
  },
}
