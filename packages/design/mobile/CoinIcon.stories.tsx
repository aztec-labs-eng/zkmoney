import type { Meta, StoryObj } from "@storybook/react-native"
import { CoinIcon } from "./CoinIcon"

const meta = {
  title: "Avatars/CoinIcon",
  component: CoinIcon,
} satisfies Meta<typeof CoinIcon>

export default meta
type Story = StoryObj<typeof meta>

export const OnEthereum: Story = { args: { symbol: "USDC", chain: "ethereum" } }

export const Alone: Story = { args: { symbol: "DAI", size: 52 } }

export const NoLogo: Story = { args: { symbol: "TST", chain: "ethereum" } }
