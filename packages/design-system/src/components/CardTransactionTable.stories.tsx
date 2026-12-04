import type { Meta, StoryObj } from "@storybook/react-vite"
import { CardTransactionTable } from "@obsidion/web-ds"

const meta = {
  title: "Rows & Lists/CardTransactionTable (proposed)",
  component: CardTransactionTable,
  decorators: [(Story) => <div style={{ width: 760 }}>{Story()}</div>],
} satisfies Meta<typeof CardTransactionTable>

export default meta
type Story = StoryObj<typeof meta>

export const PendingAndSettled: Story = {
  args: {
    columns: ["Merchant", "Status", "Date", "Amount"],
    groups: [
      {
        label: "Pending · counts toward held",
        tone: "pending",
        rows: [{ id: "1", cells: ["Taquería El Califa", "Pending", "Today"], amount: "−$37.40" }],
      },
      {
        label: "Settled",
        rows: [
          { id: "2", cells: ["Amazon Mexico", "Settled", "30 November"], amount: "−$64.99" },
          { id: "3", cells: ["Uber", "Refund", "29 November"], amount: "+$12.00" },
        ],
      },
    ],
  },
}
