import type { Meta, StoryObj } from "@storybook/react-vite"
import { CountBadge, SideNavItem } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/SideNavItem",
  component: SideNavItem,
  decorators: [(Story) => <div style={{ width: 252 }}>{Story()}</div>],
} satisfies Meta<typeof SideNavItem>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: { icon: "coins", label: "Savings" },
}

export const Selected: Story = {
  args: { icon: "house", label: "Accounts", selected: true },
}

/** Under a non-collapsible SideNavExpandable: 36px, indented to the header's label. */
export const Sub: Story = {
  args: { icon: "receipt", label: "Payments", sub: true },
}

/** A count of open received requests; at zero the pill is gone. */
export const SubWithCount: Story = {
  args: {
    icon: "arrows-down-up",
    label: "Requests",
    sub: true,
    count: 3,
    countLabel: "3 open requests",
  },
}

export const SubSelected: Story = {
  args: { icon: "arrows-down-up", label: "Requests", sub: true, selected: true, count: 12 },
}

export const ComingSoon: Story = {
  args: { icon: "chart-line-up", label: "Invest", comingSoon: "Coming soon" },
}

export const WithBadge: Story = {
  args: {
    icon: "clock-counter-clockwise",
    label: "Activity",
    badge: <CountBadge count={1} label="1 needs attention" />,
  },
}
