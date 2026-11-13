import type { Meta, StoryObj } from "@storybook/react-vite"
import { MenuList, MenuListRow } from "@obsidion/web-ds"

const open = () => {}

const meta = {
  title: "Rows & Lists/MenuList",
  component: MenuList,
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof MenuList>

export default meta
type Story = StoryObj<typeof meta>

/** Portfolio's accounts on brand tiles: two open with balances, two coming soon. */
export const Accounts: Story = {
  args: { ariaLabel: "Accounts", children: null },
  render: (args) => (
    <MenuList {...args}>
      <MenuListRow
        icon="wallet-line"
        iconTone="brand"
        title="Wallet"
        subtitle="Available to spend"
        value="$4,820.15"
        onClick={open}
      />
      <MenuListRow
        icon="line-chart-line"
        iconTone="brand"
        title="Savings"
        subtitle="Earning 4.5% combined"
        subtitleTone="positive"
        value="$12,406.80"
        onClick={open}
      />
      <MenuListRow
        icon="coins-line"
        iconTone="brand"
        title="Invest"
        subtitle="Ether, bitcoin and gold"
        comingSoon="Coming soon"
      />
      <MenuListRow
        icon="safe-line"
        iconTone="brand"
        title="Pots"
        subtitle="Set funds aside for a goal"
        comingSoon="Coming soon"
      />
    </MenuList>
  ),
}

/** Balances still being read: one known and refreshing, one not known yet. */
export const Busy: Story = {
  args: { ariaLabel: "Accounts", children: null },
  render: (args) => (
    <MenuList {...args}>
      <MenuListRow
        icon="wallet-line"
        iconTone="brand"
        title="Wallet"
        subtitle="Available to spend"
        value="$4,820.15"
        valueBusy
        onClick={open}
      />
      <MenuListRow
        icon="line-chart-line"
        iconTone="brand"
        title="Savings"
        subtitle="Earns interest on your funds"
        valueBusy
        onClick={open}
      />
    </MenuList>
  ),
}

/** Sections not open yet, dimmed instead of labelled. */
export const Dimmed: Story = {
  args: { ariaLabel: "Accounts", children: null },
  render: (args) => (
    <MenuList {...args}>
      <MenuListRow icon="coins-line" title="Invest" subtitle="Ether, bitcoin and gold" dimmed />
      <MenuListRow icon="safe-line" title="Pots" subtitle="Set funds aside for a goal" dimmed />
    </MenuList>
  ),
}

/** Payments' verbs: rows without a value. */
export const Verbs: Story = {
  args: { ariaLabel: "Move funds", children: null },
  render: (args) => (
    <MenuList {...args}>
      <MenuListRow
        icon="arrow-down-line"
        title="Deposit"
        subtitle="From Ethereum or another chain"
        onClick={open}
      />
      <MenuListRow
        icon="arrow-right-up-line"
        title="Send"
        subtitle="To a @tag or a wallet address"
        onClick={open}
      />
      <MenuListRow
        icon="qr-code-line"
        title="Receive"
        subtitle="Share your @tag or QR code"
        onClick={open}
      />
      <MenuListRow
        icon="arrow-left-down-line"
        title="Request"
        subtitle="Ask someone for funds with a link"
        onClick={open}
      />
      <MenuListRow
        icon="expand-right-line"
        title="Withdraw"
        subtitle="To a fresh address, wallet or card"
        onClick={open}
      />
    </MenuList>
  ),
}

/** On a phone, long labels end in an ellipsis. */
export const Phone: Story = {
  ...Accounts,
  decorators: [(Story) => <div style={{ width: 370 }}>{Story()}</div>],
}
