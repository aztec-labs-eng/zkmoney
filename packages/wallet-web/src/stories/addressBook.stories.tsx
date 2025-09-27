import type { Meta, StoryObj } from "@storybook/react"
import {
  AccountProvider,
  UIConfigProvider,
  AssetProvider,
  AztecProvider,
} from "@obsidion/front-core"
import { GoogleOAuthProvider } from "@react-oauth/google"
import { AddressBook } from "src/components/AddressBook"

// Mock the account context
const mockAccountContext = {
  accountExists: false,
  createAccount: async () => "0x1234567890123456789012345678901234567890",
  createSecretKey: async () => true,
  obsidionAccount: {
    address: "0x1234567890123456789012345678901234567890",
    publicKey: "0x1234567890123456789012345678901234567890123456789012345678901234",
  },
}

// Mock the asset context
const mockAssetContext = {
  loadAssets: async () => {},
}

// Mock PXE hook
const mockPXE = {
  pxe: {},
}

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID

const meta = {
  title: "Components/AddressBook",
  component: AddressBook,
  parameters: {
    layout: "centered",
    // Mock contexts for the story
    context: {
      accountContext: mockAccountContext,
      assetContext: mockAssetContext,
      pxe: mockPXE,
    },
  },
  decorators: [
    (Story) => (
      <div className="dark">
        <div className="w-[600px] h-[600px] relative bg-white dark:bg-gray-800 shadow-xl">
          <UIConfigProvider>
            <AztecProvider>
              <AccountProvider>
                <AssetProvider>
                  <GoogleOAuthProvider clientId={CLIENT_ID}>
                    <Story />
                  </GoogleOAuthProvider>
                </AssetProvider>
              </AccountProvider>
            </AztecProvider>
          </UIConfigProvider>
        </div>
      </div>
    ),
  ],
  tags: ["autodocs"],
} satisfies Meta<typeof AddressBook>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: {},
}
