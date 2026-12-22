import type { Meta, StoryObj } from "@storybook/react-vite"
import { FocusAmount, FocusSheet, PrimaryGradientButton } from "@obsidion/web-ds"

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

export const Pay: Story = {
  args: {
    title: "Pay honktheg00se",
    description: "Your share of Dinner at Taberna",
    focus: <FocusAmount amount="$31.00" caption="Balance: $0.00" />,
    actions: <PrimaryGradientButton title="Add money" onClick={noop} />,
    onClose: noop,
  },
}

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
