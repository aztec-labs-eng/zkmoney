import type { Meta, StoryObj } from "@storybook/react-vite"
import { ContactAvatar } from "@obsidion/web-ds"

const meta = {
  title: "Avatars/ContactAvatar",
  component: ContactAvatar,
} satisfies Meta<typeof ContactAvatar>

export default meta
type Story = StoryObj<typeof meta>

export const Friend: Story = { args: { kind: "friend", name: "alex" } }

export const WalletWithoutLogo: Story = { args: { kind: "wallet", name: "Rainbow" } }

export const Logo: Story = {
  args: {
    kind: "logo",
    name: "ether.fi",
    src: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 44 44'><rect width='44' height='44' fill='%232b1a6e'/><path d='M12 30 30 12' stroke='%237c8cff' stroke-width='4'/></svg>",
  },
}

export const HeaderSize: Story = { args: { kind: "friend", name: "beaver", size: 36 } }
