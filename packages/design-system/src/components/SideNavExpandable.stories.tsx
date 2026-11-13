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
  onToggle: () => {},
  toggleLabel: "Show wallet pages",
}

export const Expanded: Story = {
  args: {
    ...base,
    expanded: true,
    children: (
      <>
        <SideNavItem icon="add-large-line" label="Payments" />
        <SideNavItem icon="arrow-left-right-fill" label="Requests" />
      </>
    ),
  },
}

export const Collapsed: Story = {
  args: { ...base, expanded: false, children: null },
}

/** A sub-page is the current page. */
export const SubItemSelected: Story = {
  args: {
    ...base,
    expanded: true,
    children: (
      <>
        <SideNavItem icon="arrow-down-line" label="Payments" selected />
        <SideNavItem icon="arrow-left-right-fill" label="Requests" />
      </>
    ),
  },
}

export const Selected: Story = {
  args: { ...base, selected: true, expanded: false, children: null },
}
