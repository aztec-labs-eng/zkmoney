import type { Meta, StoryObj } from "@storybook/react-vite"
import { CancelConfirmSheet } from "@obsidion/web-ds"

const sheet = { background: "var(--surface-sheet)", borderRadius: 24 }

const meta = {
  title: "Sheets & Modals/CancelConfirmSheet",
  component: CancelConfirmSheet,
  decorators: [
    (Story) => (
      <div style={{ width: 360 }}>
        <div style={sheet}>{Story()}</div>
      </div>
    ),
  ],
} satisfies Meta<typeof CancelConfirmSheet>

export default meta
type Story = StoryObj<typeof meta>

export const CancelSend: Story = {
  args: { flow: "send", estimatedFee: "$0.04" },
}

export const CancelWithdraw: Story = {
  args: { flow: "withdraw", estimatedFee: "$0.04" },
}

export const CancelPaylink: Story = {
  args: { flow: "paylinkCreate", estimatedFee: "$0.04" },
}
