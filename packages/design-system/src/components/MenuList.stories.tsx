import type { Meta, StoryObj } from "@storybook/react-vite"
import {
  AvatarStack,
  ComingSoonPill,
  CountBadge,
  GradientInitialAvatar,
  GradientToggle,
  MenuList,
  MenuListRow,
  PillButton,
  SegmentedControl,
} from "@obsidion/web-ds"

const open = () => {}

const meta = {
  title: "Rows & Lists/MenuList",
  component: MenuList,
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof MenuList>

export default meta
type Story = StoryObj<typeof meta>

/** The ways to add funds, each row its own card; a way not open on this network is faded. */
export const Cards: Story = {
  args: { ariaLabel: "How are you sending it?", layout: "cards", children: null },
  render: (args) => (
    <div style={{ width: 372 }}>
      <MenuList {...args}>
        <MenuListRow
          icon="wallet-line"
          iconTone="brand"
          title="Connect wallet"
          subtitle="Bridge from your wallet on Base"
          onClick={open}
        />
        <MenuListRow
          icon="qr-code"
          title="Show deposit address"
          subtitle="Send from any exchange or wallet"
          comingSoon="Coming soon"
        />
      </MenuList>
    </div>
  ),
}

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

/** Rows that lead with an avatar instead of an icon disc, as Savings' positions and Contacts. */
export const WithLeading: Story = {
  args: { ariaLabel: "Your position", children: null },
  render: (args) => (
    <MenuList {...args}>
      <MenuListRow
        leading={<GradientInitialAvatar name="Sky Savings" size={40} />}
        title="Sky Savings"
        subtitle="USDS · 4.5% APY"
        value="$12,406.80"
        onClick={open}
      />
      <MenuListRow
        leading={<GradientInitialAvatar name="alex" size={40} />}
        title="@alex"
        subtitle="zk.money"
        onClick={open}
      />
    </MenuList>
  ),
}

/** A "New" pill leading the subtitle line, as a vault just added to Savings. */
export const WithBadge: Story = {
  args: { ariaLabel: "Your position", children: null },
  render: (args) => (
    <MenuList {...args}>
      <MenuListRow
        leading={<GradientInitialAvatar name="Sky Savings" size={40} />}
        title="Sky Savings Rate"
        subtitle="USDS · 3.8% APY"
        value="$0.98"
        onClick={open}
      />
      <MenuListRow
        leading={<GradientInitialAvatar name="Steakhouse" size={40} />}
        title="Steakhouse Prime on Morpho"
        badge={<ComingSoonPill size="sm" label="New" />}
        subtitle="USDC · 4.5% APY"
        value="$20.00"
        onClick={open}
      />
    </MenuList>
  ),
}

/** A row whose labels wrap rather than end in an ellipsis, as the Contacts requests entry. */
export const Wrapping: Story = {
  args: { ariaLabel: "Requests", children: null },
  render: (args) => (
    <MenuList {...args}>
      <MenuListRow
        leading={<AvatarStack names={["mina", "paul", "jo"]} />}
        title="Requests from people not in your contacts"
        subtitle="@mina.zk.money, @paul.zk.money and 1 more requested funds from you."
        value={<CountBadge count={3} label="3 requests" />}
        wrap
        onClick={open}
      />
    </MenuList>
  ),
  decorators: [(Story) => <div style={{ width: 370 }}>{Story()}</div>],
}

/** The Activity page's entry card: the tighter gaps that `tight` sets. */
export const Tight: Story = {
  args: { ariaLabel: "Paylinks", children: null },
  render: (args) => (
    <MenuList {...args}>
      <MenuListRow
        icon="link"
        title="Paylinks"
        subtitle="Funds you sent by link, not claimed yet."
        value={<CountBadge count={2} label="2 unclaimed paylinks" />}
        tight
        wrap
        onClick={open}
      />
    </MenuList>
  ),
  decorators: [(Story) => <div style={{ width: 402 }}>{Story()}</div>],
}

/** Settings: the compact density, with a value, a toggle, a segmented control, a described row and external links. */
export const Settings: Story = {
  args: { ariaLabel: "General", children: null, density: "compact" },
  render: (args) => (
    <MenuList {...args}>
      <MenuListRow icon="at" title="Tag" value="honktheg00se.zk.money" />
      <MenuListRow
        icon="eye-off"
        title="Hide balance"
        control={<GradientToggle isOn={false} ariaLabel="Hide balance" />}
      />
      <MenuListRow
        icon="palette-line"
        title="Appearance"
        control={
          <SegmentedControl
            variant="brand"
            ariaLabel="Appearance"
            value="dark"
            onChange={open}
            options={[
              { value: "light", label: "Light", icon: "sun-line" },
              { value: "dark", label: "Dark", icon: "moon-fill" },
            ]}
          />
        }
      />
      <MenuListRow
        icon="contacts-line"
        title="Allow requests from people not in your contacts"
        subtitle="Anyone who knows your tag can ask you for funds. Their requests go to a separate inbox in Contacts, never to Activity or notifications."
        footer={<PillButton label="3 pending" trailingIcon="arrow-right-s-line" onClick={open} />}
        wrap
        control={
          <GradientToggle isOn ariaLabel="Allow requests from people not in your contacts" />
        }
      />
      <MenuListRow icon="gift" title="Sponsored transactions" value="84 left" onClick={open} />
      <MenuListRow icon="question-circle" title="FAQs" external onClick={open} />
    </MenuList>
  ),
}

/** A request from someone not in the contacts: a chip beside the tag, the amount and two pills. */
export const RequestRows: Story = {
  args: { ariaLabel: "Requests", children: null },
  render: (args) => (
    <MenuList {...args}>
      {[
        ["mina", "$42.00", "Dinner split · 2h ago"],
        ["paul_c", "$1,250.00", "Invoice #204 · Yesterday"],
      ].map(([tag, amount, meta]) => (
        <MenuListRow
          key={tag}
          leading={<GradientInitialAvatar name={tag!} size={40} />}
          title={`@${tag}.zk.money`}
          titleBadge="Not in your contacts"
          subtitle={meta}
          value={amount}
          stack
          control={
            <>
              <PillButton label="Decline" size="md" onClick={() => {}} />
              <PillButton label="View" size="md" tone="brand" onClick={() => {}} />
            </>
          }
        />
      ))}
    </MenuList>
  ),
}
