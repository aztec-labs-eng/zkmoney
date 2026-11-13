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
  const [page, setPage] = useState("portfolio")
  const [expanded, setExpanded] = useState(true)
  const item = (name: string, icon: string, label: string) => (
    <SideNavItem icon={icon} label={label} selected={page === name} onClick={() => setPage(name)} />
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
      {item("portfolio", "home-3-line", "Portfolio")}
      <SideNavGroupLabel>Accounts</SideNavGroupLabel>
      <SideNavExpandable
        icon="wallet-line"
        label="Wallet"
        selected={page === "wallet"}
        expanded={expanded}
        onSelect={() => setPage("wallet")}
        onToggle={() => setExpanded(!expanded)}
        toggleLabel="Show wallet pages"
      >
        {item("payments", "add-large-line", "Payments")}
        {item("requests", "arrow-left-right-fill", "Requests")}
      </SideNavExpandable>
      {item("savings", "line-chart-line", "Savings")}
      <SideNavItem icon="coins-line" label="Invest" comingSoon="Coming soon" />
      <SideNavItem icon="safe-line" label="Pots" comingSoon="Coming soon" />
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

/** The 300px rail of the Portfolio frame, at the shell's 832px height. */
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
