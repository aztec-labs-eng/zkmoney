import { X, QrCode, Copy, Globe, UserPlus, PlusCircleIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { CopyIconButton } from ".."
import { useAccountContext, useNetworkContext, useAssetContext } from "src/contexts"
import { QRCodeSVG } from "qrcode.react"
import { NetworkStorage, Token, TokenStorage } from "src/backend"
import { CreateEntry } from "./CreateEntry"
import { AddTokenModal } from "./AddToken"
import { useAddressBook, useTokenAction } from "src/hooks"

interface ReceiveFundsModalProps {
  opened: boolean
  onClose: () => void
}

export function ReceiveFunds(
  { opened, onClose }: ReceiveFundsModalProps = {
    opened: false,
    onClose: () => {},
  },
) {
  const { obsidionAccount } = useAccountContext()
  const { tokenService, loadAssets } = useAssetContext()
  const { addContact } = useAddressBook()
  const { addToken } = useTokenAction(tokenService)
  const [showQR, setShowQR] = useState(false)
  const [activeView, setActiveView] = useState<"qr" | "address">("address")
  const [createEntryOpened, setCreateEntryOpened] = useState(false)
  const [addTokenOpened, setAddTokenOpened] = useState(false)
  const [contactErrors, setContactErrors] = useState<{
    addressError?: string
    emailError?: string
    nameError?: string
  }>({})
  const address = obsidionAccount?.getAddress().toString() || ""

  // Format address for better readability (first 6 and last 4 chars)
  const formatAddressForDisplay = (addr: string) => {
    if (!addr) return ""
    if (addr.length <= 10) return addr
    return `${addr.substring(0, 6)}...${addr.substring(addr.length - 4)}`
  }

  const handleCreateEntryClose = () => {
    setCreateEntryOpened(false)
    // Clear any previous errors when closing
    setContactErrors({})
  }

  const handleCreateEntrySave = async (
    name: string,
    address: string,
    email?: string,
    verified?: boolean,
  ) => {
    console.log("Contact save requested:", { name, address, email, verified })

    try {
      const result = await addContact(name, address, email, verified)

      if (result.success) {
        console.log("Contact added successfully")
        setCreateEntryOpened(false)
        setContactErrors({})
        // You could add a toast notification here to confirm the contact was saved
      } else if (result.errors) {
        console.log("Contact addition failed with errors:", result.errors)
        setContactErrors(result.errors)
        // Don't close modal if there are errors, let user fix them
      }
    } catch (error) {
      console.error("Unexpected error adding contact:", error)
      setContactErrors({ addressError: "An unexpected error occurred" })
    }
  }

  const handleAddTokenClose = () => {
    setAddTokenOpened(false)
  }

  // TODO: This is a duplicate of the handleAddToken in Balances.tsx
  const handleAddToken = async (tokenData: { address: string; tokenInfo?: any }) => {
    console.log("Adding token...", tokenData.address)
    if (!tokenService) {
      console.error("PXE or Aztec Node or Token Service not found")
      return
    }

    try {
      let tokenInfo = tokenData.tokenInfo

      // Only fetch token information if not already provided
      if (!tokenInfo) {
        console.log("Fetching token information for", tokenData.address)
        tokenInfo = await tokenService.fetchTokenInformation(tokenData.address)
        if (!tokenInfo) {
          console.error("Token information not found")
          return
        }
      } else {
        console.log("Using provided token information for", tokenData.address)
      }

      const token = {
        address: tokenData.address,
        name: tokenInfo.name,
        symbol: tokenInfo.symbol,
        decimals: tokenInfo.decimals,
      }

      // Just add the token globally now
      TokenStorage.addToken(token)

      loadAssets({
        skipLocal: true,
        tokensToUpdateBalance: [token],
        bypassLoadingCheck: true,
      })
    } catch (error) {
      console.error("Error adding asset:", error)
      throw error
    }
  }

  useEffect(() => {
    if (!opened) return

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose()
      }
    }

    window.addEventListener("keydown", handleEscape)
    return () => window.removeEventListener("keydown", handleEscape)
  }, [opened, onClose])

  // Show QR code with animation when modal opens
  useEffect(() => {
    if (opened) {
      const timer = setTimeout(() => setShowQR(true), 300)
      return () => {
        clearTimeout(timer)
        setShowQR(false)
      }
    }
  }, [opened])

  if (!opened) return null

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm animate-fadeIn"
        onClick={onClose}
      >
        <div
          className="w-full max-w-[450px] rounded-xl bg-white p-6 shadow-2xl dark:bg-gray-800 animate-scaleIn"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mb-6 flex items-center justify-between">
            <h2 className="text-2xl font-bold text-gray-900 dark:text-white">Receive Assets</h2>
            <button
              onClick={onClose}
              className="rounded-full p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-200 transition-colors"
              aria-label="Close"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="mb-4">
            <p className="text-gray-600 dark:text-gray-300">
              Share your wallet address to receive assets from other users.
            </p>
            <div className="mt-2 flex items-center text-xs text-purple-600 dark:text-blue-400">
              <Globe className="h-3 w-3 mr-1" />
              <span>Network: {NetworkStorage.getNetworkSync().displayName || "Unknown"}</span>
            </div>
            <p className="text-gray-600 dark:text-gray-300 mt-2">
              1. Before you can receive an asset, you will need to import the token into your
              wallet.
            </p>
            <p className="text-gray-600 dark:text-gray-300">
              2. Add the sender into your contacts list.
            </p>
          </div>

          {/* View Toggle */}
          <div className="mb-6">
            <div className="flex p-1 bg-gray-100 dark:bg-gray-700 rounded-lg">
              <button
                onClick={() => setActiveView("address")}
                className={`flex-1 flex items-center justify-center gap-2 py-2 rounded-md transition-colors ${
                  activeView === "address"
                    ? "bg-white dark:bg-gray-600 text-purple-600 dark:text-blue-400 shadow-sm"
                    : "text-gray-600 dark:text-gray-300 hover:text-purple-600 dark:hover:text-blue-400"
                }`}
              >
                <Copy className="h-4 w-4" />
                <span>Address</span>
              </button>
              <button
                onClick={() => setActiveView("qr")}
                className={`flex-1 flex items-center justify-center gap-2 py-2 rounded-md transition-colors ${
                  activeView === "qr"
                    ? "bg-white dark:bg-gray-600 text-purple-600 dark:text-blue-400 shadow-sm"
                    : "text-gray-600 dark:text-gray-300 hover:text-purple-600 dark:hover:text-blue-400"
                }`}
              >
                <QrCode className="h-4 w-4" />
                <span>QR Code</span>
              </button>
            </div>
          </div>

          <div className="space-y-6">
            {/* QR Code Section */}
            {activeView === "qr" && (
              <div
                className={`flex justify-center transition-opacity duration-500 ${
                  showQR ? "opacity-100" : "opacity-0"
                }`}
              >
                <div className="bg-white p-4 rounded-lg">
                  {address && (
                    <div className="relative">
                      <QRCodeSVG
                        value={address}
                        size={200}
                        bgColor={"#ffffff"}
                        fgColor={"#000000"}
                        level={"H"}
                        includeMargin={false}
                        imageSettings={{
                          src: "/wallet-logo.png",
                          x: undefined,
                          y: undefined,
                          height: 40,
                          width: 40,
                          excavate: true,
                        }}
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Address Section */}
            <div className={activeView === "address" ? "block" : "hidden"}>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    Your Wallet Address
                  </label>
                </div>
                <div className="group flex items-center justify-between p-4 bg-gray-50 dark:bg-gray-700 rounded-lg border border-gray-200 dark:border-gray-600 hover:border-purple-300 dark:hover:border-blue-500 transition-all hover:shadow-md">
                  <p className="text-sm text-gray-600 dark:text-gray-300 font-mono whitespace-pre-wrap break-all pr-2">
                    {address}
                  </p>
                  <CopyIconButton text={address} size={5} position="left" />
                </div>
                <p className="text-xs text-center text-gray-500 dark:text-gray-400 mt-1">
                  Click to copy your address
                </p>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="pt-2 space-y-3">
              <div className="flex gap-3">
                <button
                  onClick={() => setCreateEntryOpened(true)}
                  className="flex-1 rounded-lg bg-gray-100 dark:bg-gray-700 px-4 py-3 text-center font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors flex items-center justify-center gap-2"
                >
                  <UserPlus className="h-4 w-4" />
                  Add Contact
                </button>
                <button
                  onClick={() => setAddTokenOpened(true)}
                  className="flex-1 rounded-lg bg-gray-100 dark:bg-gray-700 px-4 py-3 text-center font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors flex items-center justify-center gap-2"
                >
                  <PlusCircleIcon className="h-4 w-4" />
                  Add Asset
                </button>
              </div>
              <button
                onClick={onClose}
                className="w-full rounded-lg bg-purple-600 px-4 py-3 text-center font-medium text-white hover:bg-purple-700 dark:bg-blue-600 dark:hover:bg-blue-700 transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* CreateEntry Modal */}
      <CreateEntry
        opened={createEntryOpened}
        onClose={handleCreateEntryClose}
        onSave={handleCreateEntrySave}
        addressError={contactErrors.addressError}
        emailError={contactErrors.emailError}
        nameError={contactErrors.nameError}
      />

      {/* AddToken Modal */}
      <AddTokenModal
        opened={addTokenOpened}
        onClose={handleAddTokenClose}
        onSave={handleAddToken}
      />
    </>
  )
}
