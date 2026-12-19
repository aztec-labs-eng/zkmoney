import type { Meta, StoryObj } from "@storybook/react-vite"
import { FocusAmount, FocusSheet, PrimaryGradientButton } from "@obsidion/web-ds"

// Mirrors the wallet's bare modal card, which hosts the sheet.
const card = {
  boxSizing: "border-box",
  width: 480,
  padding: 24,
  borderRadius: 32,
  background: "var(--surface-sheet)",
} as const

const meta = {
  title: "Sheets & Modals/FocusSheet",
  component: FocusSheet,
  decorators: [(Story) => <div style={card}>{Story()}</div>],
} satisfies Meta<typeof FocusSheet>

export default meta
type Story = StoryObj<typeof meta>

const noop = () => {}

/** Paper b261L: paying a split share the balance can't cover. */
export const Pay: Story = {
  args: {
    title: "Pay honktheg00se",
    description: "Your share of Dinner at Taberna",
    focus: <FocusAmount amount="$31.00" caption="Balance: $0.00" />,
    actions: <PrimaryGradientButton title="Add money" onClick={noop} />,
    onClose: noop,
  },
}

/** No description, and two buttons. */
export const TwoButtons: Story = {
  args: {
    title: "Pay @bo",
    focus: <FocusAmount amount="$24.00" caption="Balance: $1,284.50" />,
    actions: (
      <>
        <PrimaryGradientButton title="Pay" onClick={noop} />
        <PrimaryGradientButton title="Decline" buttonStyle="plain" onClick={noop} />
      </>
    ),
    onClose: noop,
    onBack: noop,
  },
}

/** Figma 2637:49539: a request from someone outside the contacts, the amount on the sheet. */
export const PlainFocus: Story = {
  args: {
    title: "Payment request",
    focus: <FocusAmount amount="$42.00" caption="Requested Jun 15, 7:25 PM" />,
    plainFocus: true,
    actions: (
      <>
        <PrimaryGradientButton title="Decline" buttonStyle="secondary" onClick={noop} />
        <PrimaryGradientButton title="Pay" onClick={noop} />
      </>
    ),
    actionsRow: true,
    footer: "Paying adds @mina.zk.money to your contacts.",
    onClose: noop,
  },
}
