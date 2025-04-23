import type { Meta, StoryObj } from "@storybook/react"
import { ConfirmTx } from "../components/popups/ConfirmTx"
import { UIManager } from "src/backend"
import { SerializedFunctionCall } from "@nemi-fi/wallet-sdk/internal"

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
      selector: "transfer_in_public",
      args: ["0x3456789012345678901234567890123456789012", "1000000000000000000"],
    } as SerializedFunctionCall,
  ],
  authWitnesses: [
    {
      caller: "0x1234567890123456789012345678901234567890",
      action: {
        to: "0x2345678901234567890123456789012345678901",
        selector: "transfer_in_public",
        args: ["0x3456789012345678901234567890123456789012", "1000000000000000000"],
      } as SerializedFunctionCall,
    },
  ],
}

export const Default: Story = {
  args: {
    requestParam: mockSendTxParams,
    account: mockAccount as any,
    uiManager: new UIManager(),
    component: "ConfirmTx",
  },
}
