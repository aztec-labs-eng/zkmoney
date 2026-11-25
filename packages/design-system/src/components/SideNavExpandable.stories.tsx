import type { Meta, StoryObj } from "@storybook/react-vite"
import { SideNavExpandable, SideNavItem } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/SideNavExpandable",
  component: SideNavExpandable,
  decorators: [(Story) => <div style={{ width: 252 }}>{Story()}</div>],
} satisfies Meta<typeof SideNavExpandable>

export default meta
type Story = StoryObj<typeof meta>

const base = {
  icon: "wallet-line",
  label: "Wallet",
  onSelect: () => {},
  toggleLabel: "Show wallet pages",
}

export const Expanded: Story = {
  args: {
    ...base,
    children: (
      <>
        <SideNavItem icon="exchange-funds-line" label="Payments" sub />
        <SideNavItem icon="arrow-up-down-fill" label="Requests" sub count={3} />
      </>
    ),
  },
}

/** A sub-page is the current page. Collapse it with the chevron and the header takes the selection. */
export const SubItemSelected: Story = {
  args: {
    ...base,
    childSelected: true,
    children: (
      <>
        <SideNavItem icon="exchange-funds-line" label="Payments" sub selected />
        <SideNavItem icon="arrow-up-down-fill" label="Requests" sub count={3} />
      </>
    ),
  },
}

/** No chevron: the sub-entries always show. */
export const NotCollapsible: Story = {
  args: {
    ...base,
    selected: true,
    collapsible: false,
    children: (
      <>
        <SideNavItem icon="exchange-funds-line" label="Payments" sub />
        <SideNavItem icon="arrow-up-down-fill" label="Requests" sub count={3} />
      </>
    ),
  },
}

/** Closed with the chevron: the sub-entries hide and the chevron points right. */
export const Collapsed: Story = {
  args: {
    ...base,
    expanded: false,
    onExpandedChange: () => {},
    children: (
      <>
        <SideNavItem icon="exchange-funds-line" label="Payments" sub />
        <SideNavItem icon="arrow-up-down-fill" label="Requests" sub />
      </>
    ),
  },
}

export const Selected: Story = {
  args: {
    ...base,
    selected: true,
    children: <SideNavItem icon="exchange-funds-line" label="Payments" sub />,
  },
}
