import type { Meta, StoryObj } from "@storybook/react-vite"
import { HomeQuickActionsRow } from "@obsidion/web-ds"

const meta = {
  title: "Buttons/HomeQuickActionsRow",
  component: HomeQuickActionsRow,
} satisfies Meta<typeof HomeQuickActionsRow>

export default meta
type Story = StoryObj<typeof meta>

export const FourActions: Story = {
  args: {
    actions: [
      { title: "Send", icon: "arrow-up-right" },
      { title: "Scan", icon: "scan" },
      { title: "Add funds", icon: "arrow-down-circle" },
      { title: "Withdraw", icon: "arrow-up-circle" },
    ],
  },
}

export const ThreeActions: Story = {
  args: {
    actions: [
      { title: "Send", icon: "arrow-up-right" },
      { title: "Request", icon: "arrow-down-left" },
      { title: "Scan", icon: "qr-code" },
    ],
  },
}

/** The shell's tiles, as in `BalanceHeroCard`. */
export const Large: Story = {
  args: {
    size: "lg",
    actions: [
      { title: "Deposit", icon: "arrow-down" },
      { title: "Send", icon: "arrow-up-right" },
      { title: "Move", icon: "arrow-up-right" },
      { title: "Withdraw", icon: "arrow-line-right" },
    ],
  },
}

export const WithDisabled: Story = {
  args: {
    actions: [
      { title: "Send", icon: "arrow-up-right" },
      { title: "Request", icon: "arrow-down-left", disabled: true },
      { title: "Add funds", icon: "arrow-down-circle", disabled: true },
      { title: "Withdraw", icon: "arrow-up-circle", disabled: true },
    ],
  },
}
