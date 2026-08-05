import type { Meta, StoryObj } from "@storybook/react-vite"
import type { ReactNode } from "react"
import { GradientInitialAvatar, GradientText, SideNav } from "@obsidion/web-ds"
import { useState } from "react"

const ITEMS = [
  { key: "overview", label: "Overview", icon: "home" },
  { key: "deposits", label: "Deposits", icon: "tray-deposit" },
  { key: "withdrawals", label: "Withdrawals", icon: "tray-withdraw" },
  { key: "balances", label: "Balances", icon: "wallet" },
  { key: "paylinks", label: "Paylinks", icon: "link" },
  { key: "settings", label: "Settings", icon: "filter" },
]

const meta = {
  title: "Navigation/SideNav",
  component: SideNav,
} satisfies Meta<typeof SideNav>

export default meta
type Story = StoryObj<typeof meta>

const frame = (children: ReactNode) => (
  <div style={{ height: 480, display: "flex" }}>{children}</div>
)

function Interactive({
  collapsed,
  badge,
  footer,
}: {
  collapsed?: boolean
  badge?: boolean
  footer?: boolean
}) {
  const [active, setActive] = useState("overview")
  const items = badge ? ITEMS.map((i) => (i.key === "deposits" ? { ...i, badge: "3" } : i)) : ITEMS
  return (
    <SideNav
      brand={
        <GradientText size={18} weight={700}>
          zk.money
        </GradientText>
      }
      items={items}
      activeKey={active}
      onSelect={setActive}
      collapsed={collapsed}
      footer={
        footer ? (
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <GradientInitialAvatar name="cyphergirl" size={32} />
            <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
              @cyphergirl
            </span>
          </div>
        ) : undefined
      }
    />
  )
}

const args = { items: ITEMS, activeKey: "overview", onSelect: () => {} }

export const Basic: Story = {
  args,
  render: () => frame(<Interactive />),
}

export const WithFooter: Story = {
  args,
  render: () => frame(<Interactive footer />),
}

export const IconRail: Story = {
  args,
  render: () => frame(<Interactive collapsed footer />),
}

export const WithBadge: Story = {
  args,
  render: () => frame(<Interactive badge />),
}
