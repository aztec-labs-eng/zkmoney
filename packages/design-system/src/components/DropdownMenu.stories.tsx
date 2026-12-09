import { useState } from "react"
import type { Meta, StoryObj } from "@storybook/react-vite"
import { AccountPill, DropdownMenu, TopNavIconButton } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/DropdownMenu",
  component: DropdownMenu,
  decorators: [
    (Story) => (
      <div style={{ display: "flex", justifyContent: "flex-end", minHeight: 180 }}>{Story()}</div>
    ),
  ],
} satisfies Meta<typeof DropdownMenu>

export default meta
type Story = StoryObj<typeof meta>

const items = [
  { icon: "settings", label: "Settings", onSelect: () => {} },
  { icon: "logout", label: "Log out", onSelect: () => {} },
]

/** The account menu under the desktop account pill. */
export const AccountMenu: Story = {
  args: {
    open: true,
    onClose: () => {},
    items,
    id: "account-menu",
    ariaLabel: "Account",
    children: null,
  },
  render: (args) => {
    const [open, setOpen] = useState(args.open)
    return (
      <DropdownMenu {...args} open={open} onClose={() => setOpen(false)}>
        <AccountPill
          name="honktheg00se"
          domain=".zk.money"
          chevron
          ariaLabel="Account menu"
          menu={{ expanded: open, controls: args.id }}
          onClick={() => setOpen(!open)}
        />
      </DropdownMenu>
    )
  },
}

/** The account menu under the phone's account button, at the start of the top bar. */
export const PhoneAccountMenu: Story = {
  args: { ...AccountMenu.args, align: "start" },
  decorators: [(Story) => <div style={{ display: "flex", minHeight: 180 }}>{Story()}</div>],
  render: (args) => {
    const [open, setOpen] = useState(args.open)
    return (
      <DropdownMenu {...args} open={open} onClose={() => setOpen(false)}>
        <TopNavIconButton
          variant="brand"
          icon="user-line"
          ariaLabel="Account menu"
          hasPopup="menu"
          expanded={open}
          controls={open ? args.id : undefined}
          onClick={() => setOpen(!open)}
        />
      </DropdownMenu>
    )
  },
}
