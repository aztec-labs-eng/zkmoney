import type { Meta, StoryObj } from "@storybook/react-vite"
import { AlertBadge, SideNavItem } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/SideNavItem",
  component: SideNavItem,
  decorators: [(Story) => <div style={{ width: 252 }}>{Story()}</div>],
} satisfies Meta<typeof SideNavItem>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: { icon: "line-chart-line", label: "Savings" },
}

export const Selected: Story = {
  args: { icon: "home-3-line", label: "Portfolio", selected: true },
}

export const ComingSoon: Story = {
  args: { icon: "coins-line", label: "Invest", comingSoon: "Coming soon" },
}

export const WithBadge: Story = {
  args: {
    icon: "history-line",
    label: "Activity",
    badge: <AlertBadge label="Needs attention" />,
  },
}
