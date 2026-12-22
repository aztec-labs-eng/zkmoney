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
  icon: "wallet",
  label: "Wallet",
  onSelect: () => {},
  toggleLabel: "Show wallet pages",
}

export const Expanded: Story = {
  args: {
    ...base,
    children: (
      <>
        <SideNavItem icon="receipt" label="Payments" sub />
        <SideNavItem icon="arrows-down-up" label="Requests" sub count={3} />
      </>
    ),
  },
}

export const SubItemSelected: Story = {
  args: {
    ...base,
    childSelected: true,
    children: (
      <>
        <SideNavItem icon="receipt" label="Payments" sub selected />
        <SideNavItem icon="arrows-down-up" label="Requests" sub count={3} />
      </>
    ),
  },
}

export const NotCollapsible: Story = {
  args: {
    ...base,
    selected: true,
    collapsible: false,
    children: (
      <>
        <SideNavItem icon="receipt" label="Payments" sub />
        <SideNavItem icon="arrows-down-up" label="Requests" sub count={3} />
      </>
    ),
  },
}

export const Collapsed: Story = {
  args: {
    ...base,
    expanded: false,
    onExpandedChange: () => {},
    children: (
      <>
        <SideNavItem icon="receipt" label="Payments" sub />
        <SideNavItem icon="arrows-down-up" label="Requests" sub />
      </>
    ),
  },
}

export const Selected: Story = {
  args: {
    ...base,
    selected: true,
    children: <SideNavItem icon="receipt" label="Payments" sub />,
  },
}
