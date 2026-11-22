import type { Meta, StoryObj } from "@storybook/react-native"
import { BalanceSkeleton } from "./BalanceSkeleton"

const meta = {
  title: "Rows & Lists/BalanceSkeleton",
  component: BalanceSkeleton,
} satisfies Meta<typeof BalanceSkeleton>

export default meta
type Story = StoryObj<typeof meta>

export const Wallet: Story = {}
