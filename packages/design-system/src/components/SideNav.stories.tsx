import type { Meta, StoryObj } from "@storybook/react-vite"
import { useState } from "react"
import {
  SearchField,
  SideNav,
  SideNavExpandable,
  SideNavFooterCard,
  SideNavGroupLabel,
  SideNavItem,
} from "@obsidion/web-ds"

const brand = (
  <>
    <span
      style={{
        width: 44,
        height: 44,
        borderRadius: "var(--radius-8)",
        background: "var(--gradient-brand)",
      }}
    />
    <span style={{ fontSize: "var(--font-size-24)" }}>zk.money</span>
  </>
)

function Menu({ variant }: { variant?: "rail" | "drawer" }) {
  const [page, setPage] = useState("wallet")
  const item = (name: string, icon: string, label: string, sub?: { count?: number }) => (
    <SideNavItem
      icon={icon}
      label={label}
      selected={page === name}
      onClick={() => setPage(name)}
      sub={!!sub}
      count={sub?.count}
      countLabel={sub?.count ? `${sub.count} open requests` : undefined}
    />
  )
  return (
    <SideNav
      ariaLabel="Main"
      variant={variant}
      brand={brand}
      search={<SearchField placeholder="Search" aria-label="Search" />}
      bottom={
        <>
          {item("activity", "history-line", "Activity")}
          {item("contacts", "contacts-book-line", "Contacts")}
        </>
      }
      footer={<SideNavFooterCard icon="hearts-fill" label="Give feedback" />}
    >
      {item("accounts", "home-3-line", "Accounts")}
      <SideNavExpandable
        icon="wallet-line"
        label="Wallet"
        selected={page === "wallet"}
        childSelected={page === "payments" || page === "requests"}
        onSelect={() => setPage("wallet")}
        collapsible={false}
      >
        {item("payments", "exchange-funds-line", "Payments", {})}
        {item("requests", "arrow-up-down-fill", "Requests", { count: 3 })}
      </SideNavExpandable>
      {item("savings", "line-chart-line", "Savings")}
      <SideNavItem icon="coins-line" label="Invest" comingSoon="Coming soon" />
    </SideNav>
  )
}

/** The earlier grouping: a muted heading over a collapsible section. */
function GroupedMenu() {
  return (
    <SideNav ariaLabel="Main" brand={brand}>
      <SideNavItem icon="home-3-line" label="Accounts" />
      <SideNavGroupLabel>Accounts</SideNavGroupLabel>
      <SideNavExpandable
        icon="wallet-line"
        label="Wallet"
        onSelect={() => {}}
        toggleLabel="Show wallet pages"
      >
        <SideNavItem icon="exchange-funds-line" label="Payments" />
        <SideNavItem icon="arrow-up-down-fill" label="Requests" />
      </SideNavExpandable>
    </SideNav>
  )
}

const meta = {
  title: "Navigation/SideNav",
  component: SideNav,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof SideNav>

export default meta
type Story = StoryObj<typeof meta>

const args = { ariaLabel: "Main", brand, children: null }

/** The 300px rail of Figma 2841:1344, at the shell's 832px height. */
export const Rail: Story = {
  args,
  render: () => (
    <div style={{ height: 832 }}>
      <Menu />
    </div>
  ),
}

/** The same entries filling a phone drawer. */
export const Drawer: Story = {
  args,
  render: () => (
    <div style={{ width: 402, height: 879 }}>
      <Menu variant="drawer" />
    </div>
  ),
}

/** A group heading and a collapsible section, which the shell no longer uses. */
export const WithGroupLabel: Story = {
  args,
  render: () => (
    <div style={{ height: 520 }}>
      <GroupedMenu />
    </div>
  ),
}
