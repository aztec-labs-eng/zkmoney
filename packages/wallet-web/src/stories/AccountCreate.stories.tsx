import type { Meta, StoryObj } from "@storybook/react"
import { AccountCreate } from "../components/modals/AccountCreate"
import { AccountProvider, UIConfigProvider, AssetProvider, NetworkProvider } from 'src/contexts';
import { GoogleOAuthProvider } from "@react-oauth/google";
import { BrowserRouter } from "react-router-dom";

// Mock the account context
const mockAccountContext = {
  accountExists: false,
  createAccount: async () => "0x1234567890123456789012345678901234567890",
  createSecretKey: async () => true,
  kernelAccount: {
    address: "0x1234567890123456789012345678901234567890",
    publicKey: "0x1234567890123456789012345678901234567890123456789012345678901234",
  },
};

// Mock the asset context
const mockAssetContext = {
  loadAssets: async () => {},
};

// Mock PXE hook
const mockPXE = {
  pxe: {
  }
};

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID



const meta = {
  title: "Popups/AccountCreate",
  component: AccountCreate,
  parameters: {
    layout: "centered",
    // Mock contexts for the story
    context: {
      accountContext: mockAccountContext,
      assetContext: mockAssetContext,
      pxe: mockPXE,
    }
  },
  decorators: [
    (Story) => (
      <div className="dark">
        <div className="w-[600px] h-[600px] relative bg-white dark:bg-gray-800 shadow-xl">
          <UIConfigProvider>
            <NetworkProvider>
            <GoogleOAuthProvider clientId={CLIENT_ID}>
            <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                    <AccountProvider>
                        <AssetProvider>
                        <Story />
                        </AssetProvider>
                      </AccountProvider>
                  </BrowserRouter>
            </GoogleOAuthProvider>
            </NetworkProvider>
          </UIConfigProvider>
        </div>
      </div>
    ),
  ],
  tags: ["autodocs"],
} satisfies Meta<typeof AccountCreate>

export default meta
type Story = StoryObj<typeof meta>

export const Step1Default: Story = {
  args: {
    opened: true,
    onClose: () => {},
  },
}



