import type { Meta, StoryObj } from "@storybook/react-vite"
import { CountBadge, TopNavIconButton } from "@obsidion/web-ds"

const meta = {
  title: "Buttons/TopNavIconButton",
  component: TopNavIconButton,
} satisfies Meta<typeof TopNavIconButton>

export default meta
type Story = StoryObj<typeof meta>

export const Search: Story = {
  args: { icon: "search", ariaLabel: "Search" },
}

export const Filter: Story = {
  args: { icon: "filter", ariaLabel: "Filter" },
}

/** The shell's action-bar circle. */
export const Outline: Story = {
  args: { icon: "notification-2-line", ariaLabel: "Notifications", variant: "outline" },
}

/** A modal's close. */
export const Sheet: Story = {
  args: { icon: "x", ariaLabel: "Close", variant: "sheet" },
}

export const IconSize: Story = {
  args: { icon: "logout", ariaLabel: "Log out", variant: "outline", iconSize: 18 },
}

export const WithBadge: Story = {
  args: {
    icon: "notification-2-line",
    ariaLabel: "Notifications",
    variant: "outline",
    badge: <CountBadge count={2} label="2 new notifications" />,
  },
}

export const TrailingCluster: Story = {
  args: { icon: "qr-code", ariaLabel: "Show QR" },
  render: () => (
    <div style={{ display: "flex", gap: 8 }}>
      <TopNavIconButton icon="qr-code" ariaLabel="Show QR" />
      <TopNavIconButton icon="bell" ariaLabel="Notifications" />
      <TopNavIconButton icon="ellipsis" ariaLabel="More" />
    </div>
  ),
}
