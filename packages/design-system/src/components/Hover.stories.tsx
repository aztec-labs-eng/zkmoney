import type { Meta, StoryObj } from "@storybook/react-vite"
import { AccountPill } from "./TopBar"
import { MenuList, MenuListRow } from "./MenuList"
import { PillButton } from "./PillButton"
import { SectionHeader } from "./SectionHeader"
import { TopNavIconButton } from "./NavBars"

const meta = {
  title: "Foundations/Hover",
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const noop = () => {}

/** Point at each: every clickable surface takes the same `--surface-hover` fill over its own. */
export const Surfaces: Story = {
  render: () => (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, width: 420 }}>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <TopNavIconButton
          variant="outline"
          icon="notification-2-line"
          ariaLabel="Notifications"
          onClick={noop}
        />
        <TopNavIconButton
          variant="outline"
          icon="qr-code-line"
          ariaLabel="Receive"
          onClick={noop}
        />
        <TopNavIconButton variant="brand" icon="user-line" ariaLabel="Account" onClick={noop} />
        <AccountPill
          name="honktheg00se"
          domain=".zk.money"
          chevron
          ariaLabel="Account"
          onClick={noop}
        />
      </div>
      <SectionHeader title="Transactions" action={{ label: "View all", onClick: noop }} />
      <SectionHeader
        title="Transactions"
        action={{ label: "View all", onClick: noop, style: "link" }}
      />
      <div style={{ display: "flex", gap: 8 }}>
        <PillButton label="New request" trailingIcon="add-large-line" size="md" onClick={noop} />
        <PillButton label="View" tone="brand" size="md" onClick={noop} />
      </div>
      <MenuList>
        <MenuListRow
          icon="arrow-left-down-line"
          title="Requests"
          subtitle="2 to pay"
          onClick={noop}
        />
        <MenuListRow icon="link" title="Paylinks" subtitle="1 open" onClick={noop} />
      </MenuList>
    </div>
  ),
}
