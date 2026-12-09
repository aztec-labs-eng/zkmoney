import type { Meta, StoryObj } from "@storybook/react-vite"
import { AccountIcon } from "@obsidion/web-ds"

const meta = {
  title: "Foundations/AccountIcon",
  component: AccountIcon,
} satisfies Meta<typeof AccountIcon>

export default meta
type Story = StoryObj<typeof meta>

export const Wallet: Story = { args: { icon: "wallet-line" } }
