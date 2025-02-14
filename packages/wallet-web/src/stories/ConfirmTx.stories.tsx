import type { Meta, StoryObj } from "@storybook/react"
import { ConfirmTx } from "../components/popups/ConfirmTx"

const meta = {
  title: "Popups/ConfirmTx",
  component: ConfirmTx,
  parameters: {
    layout: "centered",
  },
  decorators: [
    (Story) => (
      <div className="dark">
        <div className="min-h-[540px] relative bg-white dark:bg-gray-800 shadow-xl p-8">
          <div className="flex flex-col items-center space-y-6">
            <Story />
          </div>
        </div>
      </div>
    ),
  ],
  tags: ["autodocs"],
} satisfies Meta<typeof ConfirmTx>

export default meta
type Story = StoryObj<typeof meta>

const mockAccount = {
  address: "0x1234567890123456789012345678901234567890",
  publicKey: "0x1234567890123456789012345678901234567890123456789012345678901234",
}

const mockSendTxParams = {
  from: "0x1234567890123456789012345678901234567890",
  calls: [
    {
      to: "0x2345678901234567890123456789012345678901",
      name: "transfer_public_to_public",
      args: ["0x3456789012345678901234567890123456789012", "1000000000000000000"],
      type: "private",
    },
  ],
}

export const Default: Story = {
  args: {
    params: [mockSendTxParams],
    account: mockAccount as any,
    onConfirm: async () => new Promise((resolve) => setTimeout(resolve, 2000)),
    onReject: async () => new Promise((resolve) => setTimeout(resolve, 2000)),
  },
}
