import type { Meta, StoryObj } from "@storybook/react"
import {
  AccountProvider,
  UIConfigProvider,
  AssetProvider,
  AztecProvider,
} from "@obsidion/front-core"
import { GoogleOAuthProvider } from "@react-oauth/google"
import { EmailPayments } from "../components/PayToEmail/EmailPayments"
import { BrowserRouter } from "react-router-dom"
import React from "react"
import { DEFAULT_DECIMALS } from "@obsidion/sdk"

// Mock data for the necessary contexts
const mockAccountContext = {
  accountExists: true,
  obsidionAccount: {
    getAddress: () => ({
      toString: () => "0x1234567890123456789012345678901234567890",
    }),
  },
  showUnlockModal: false,
}

// Mock asset context
const mockAssetContext = {
  assets: [
    {
      symbol: "WETH",
      name: "Ethereum",
      address: "0x2345678901234567890123456789012345678901",
      decimals: DEFAULT_DECIMALS,
      balance: "1000000000000000000",
      publicBalance: "500000000000000000",
      privateBalance: "500000000000000000",
      price: 2000,
      usdValue: "2000",
    },
    {
      symbol: "USDC",
      name: "USD Coin",
      address: "0x3456789012345678901234567890123456789012",
      decimals: 6,
      balance: "1000000",
      publicBalance: "500000",
      privateBalance: "500000",
      price: 1,
      usdValue: "1000",
    },
  ],
  loadAssets: async () => {},
  assetsLoading: false,
  saveSelectedAsset: () => {},
}

// Mock network context
const mockAztecContext = {
  pxe: {
    getBlockNumber: async () => 12345,
    registerAccount: async () => {},
    registerSender: async () => {},
  },
}

// Mock email context - handled by the EmailProvider

// Use a Google mock client ID
const CLIENT_ID = "mock-client-id"

// Create the story
const meta = {
  title: "Pages/EmailPayments",
  component: EmailPayments,
  parameters: {
    layout: "centered",
  },
  decorators: [
    (Story) => (
      <div className="dark">
        <div className="w-[800px] min-h-[600px] relative bg-white dark:bg-gray-800 shadow-xl p-0 overflow-hidden">
          <UIConfigProvider>
            <AztecProvider>
              <AccountProvider>
                <AssetProvider>
                  <GoogleOAuthProvider clientId={CLIENT_ID}>
                    <BrowserRouter>
                      <Story />
                    </BrowserRouter>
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
} satisfies Meta<typeof EmailPayments>

export default meta
type Story = StoryObj<typeof meta>

// Default story with the "send" tab active
export const Default: Story = {
  name: "Send Tab",
}

// Story with the "claim" tab active
export const ClaimTab: Story = {
  name: "Claim Tab",
  parameters: {
    reactRouter: {
      routePath: "/*",
      location: {
        search: "?tab=claim",
      },
    },
  },
}

// Story that simulates a claim link
export const ClaimLink: Story = {
  name: "Claim From Link",
  parameters: {
    reactRouter: {
      routePath: "/*",
      location: {
        hash: "#?secret=1234567890&sender=0x1234567890123456789012345678901234567890&partial=0x5678901234567890",
      },
    },
  },
}
