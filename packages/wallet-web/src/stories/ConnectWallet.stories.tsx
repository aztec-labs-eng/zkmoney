import { CompleteAddress } from "@aztec/circuits.js"
import type { Meta, StoryObj } from "@storybook/react"
import { AccountStorage } from "src/backend"
import { ConnectWallet } from "src/components"
import { AccountState, SIGN_KEY_TYPE } from "src/types"

const meta = {
  title: "Popups/ConnectWallet",
  component: ConnectWallet,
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
} satisfies Meta<typeof ConnectWallet>

export default meta
type Story = StoryObj<typeof meta>

const mockAccountStorage = new AccountStorage()

// Delete all accounts
mockAccountStorage.getAccounts().forEach(() => {
  const total = mockAccountStorage.getTotalAccountLen()
  mockAccountStorage.removeAccount(total - 1)
})

async function generateRandomAccount(): Promise<AccountState> {
  return {
    name: "Test Account",
    completeAddress: (await CompleteAddress.random()).toString(),
    signKeyConfig: {
      type: SIGN_KEY_TYPE.WEB_AUTHN,
      webauthnData: {
        credentialId: "123",
        pubkey: "123",
      },
      ecdsaKey: "",
      schnorrKey: "",
    },
    tokens: [],
    transactions: [],
  }
}

mockAccountStorage.addAccount(await generateRandomAccount())
mockAccountStorage.addAccount(await generateRandomAccount())
mockAccountStorage.addAccount(await generateRandomAccount())

export const Default: Story = {
  args: {
    accountStorage: mockAccountStorage,
    onConfirm: async () => new Promise((resolve) => setTimeout(resolve, 2000)),
    onReject: async () => new Promise((resolve) => setTimeout(resolve, 2000)),
  },
}
