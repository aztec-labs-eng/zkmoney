import cn from "classnames"
import { useState } from "react"
import {
  Shield,
  GlobeIcon,
  Loader2,
  ArrowRightIcon,
  HelpCircle,
  ChevronDown,
  Mail,
} from "lucide-react"
import { Visibility } from "@obsidion/sdk"
import { Asset } from "src/types"
import { shortenAddress } from "src/utils"
import { AddressInput, CopyIconButton } from "src/components"

interface EmailLookupStatus {
  success: boolean
  message: string
  address?: string
}

export function SendComponent({
  sourceType,
  setSourceType,
  destinationType,
  setDestinationType,
  isLoading,
  recipient,
  setRecipient,
  amount,
  handleAmountChange,
  isSelfTransfer,
  selectedAsset,
  amountError,
  selfTransferError,
  emailLookupStatus,
  isEmailLookupLoading,
  isEmailRecipient,
  onSuggestionSelect,
  isValidatingContact,
  addressUpdatedInfo,
}: {
  sourceType: Visibility
  setSourceType: (sourceType: Visibility) => void
  destinationType: Visibility
  setDestinationType: (destinationType: Visibility) => void
  isLoading: boolean
  recipient: { label: string; value: string }
  setRecipient: (recipient: { label: string; value: string }) => void
  amount: string
  handleAmountChange: (e: React.ChangeEvent<HTMLInputElement>) => void
  isSelfTransfer: boolean
  selectedAsset: Asset
  amountError: string | undefined
  selfTransferError: string | undefined
  emailLookupStatus: EmailLookupStatus | null
  isEmailLookupLoading: boolean
  isEmailRecipient: boolean
  onSuggestionSelect?: (suggestion: { label: string; value: string }) => Promise<void>
  isValidatingContact?: boolean
  addressUpdatedInfo?: {
    oldAddress: string
    newAddress: string
  } | null
}) {
  const amountValue = parseFloat(amount) || 0
  const dollarValue = (amountValue * selectedAsset.price).toFixed(2)
  const [showTooltip, setShowTooltip] = useState(false)
  const [sourceDropdownOpen, setSourceDropdownOpen] = useState(false)
  const [destinationDropdownOpen, setDestinationDropdownOpen] = useState(false)

  // Check if we're in a scenario requiring private-to-private (unregistered email)
  const isUnregisteredEmail =
    isEmailRecipient && emailLookupStatus !== null && !emailLookupStatus.success

  // Informational message for payment link constraint
  const showPaymentLinkInfo = isUnregisteredEmail

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2">
        <div className="flex items-center">
          <p className="text-sm font-bold text-gray-500 dark:text-gray-400">Transaction Type</p>
          <div className="relative ml-2">
            <button
              onClick={() => setShowTooltip(!showTooltip)}
              className="text-gray-400 dark:text-gray-500 hover:text-gray-500 dark:hover:text-gray-400 transition-colors"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
            {showTooltip && (
              <div className="absolute z-10 w-64 p-3 bg-white dark:bg-gray-800 rounded-lg shadow-lg top-full left-[-50px] mt-2 text-xs text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-700">
                <div className="space-y-2">
                  <p className="font-semibold border-b pb-1 border-gray-200 dark:border-gray-700">
                    Transaction Types:
                  </p>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center">
                      <Shield className="w-3 h-3 mr-1 text-purple-600 dark:text-blue-400" />
                      <span>Private</span>
                    </div>
                    <ArrowRightIcon className="w-3 h-3 text-gray-600 dark:text-gray-300" />
                    <div className="flex items-center">
                      <Shield className="w-3 h-3 mr-1 text-purple-600 dark:text-blue-400" />
                      <span>Private</span>
                    </div>
                    <span className="ml-auto text-gray-700 dark:text-gray-300">Transfer</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center">
                      <Shield className="w-3 h-3 mr-1 text-purple-600 dark:text-blue-400" />
                      <span>Private</span>
                    </div>
                    <ArrowRightIcon className="w-3 h-3 text-gray-600 dark:text-gray-300" />
                    <div className="flex items-center">
                      <GlobeIcon className="w-3 h-3 mr-1 text-purple-600 dark:text-blue-400" />
                      <span>Public</span>
                    </div>
                    <span className="ml-auto text-gray-700 dark:text-gray-300">Unshield</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center">
                      <GlobeIcon className="w-3 h-3 mr-1 text-purple-600 dark:text-blue-400" />
                      <span>Public</span>
                    </div>
                    <ArrowRightIcon className="w-3 h-3 text-gray-600 dark:text-gray-300" />
                    <div className="flex items-center">
                      <Shield className="w-3 h-3 mr-1 text-purple-600 dark:text-blue-400" />
                      <span>Private</span>
                    </div>
                    <span className="ml-auto text-gray-700 dark:text-gray-300">Shield</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center">
                      <GlobeIcon className="w-3 h-3 mr-1 text-purple-600 dark:text-blue-400" />
                      <span>Public</span>
                    </div>
                    <ArrowRightIcon className="w-3 h-3 text-gray-600 dark:text-gray-300" />
                    <div className="flex items-center">
                      <GlobeIcon className="w-3 h-3 mr-1 text-purple-600 dark:text-blue-400" />
                      <span>Public</span>
                    </div>
                    <span className="ml-auto text-gray-700 dark:text-gray-300">Transfer</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3 w-full">
          {/* Source dropdown */}
          <div className="relative flex-1">
            <button
              onClick={() => setSourceDropdownOpen(!sourceDropdownOpen)}
              disabled={isLoading || isUnregisteredEmail}
              className={`w-full p-2 flex items-center justify-between bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-md text-gray-500 dark:text-gray-300 ${
                isUnregisteredEmail ? "opacity-80 cursor-not-allowed" : ""
              }`}
            >
              <div className="flex items-center">
                {sourceType === Visibility.PRIVATE ? (
                  <Shield className="w-4 h-4 mr-2 text-purple-500 dark:text-blue-400" />
                ) : (
                  <GlobeIcon className="w-4 h-4 mr-2 text-purple-500 dark:text-blue-400" />
                )}
                <span className="text-sm font-medium">
                  {sourceType === Visibility.PRIVATE ? "Private" : "Public"}
                </span>
              </div>
              {!isUnregisteredEmail && (
                <ChevronDown className="w-4 h-4 text-gray-500 dark:text-gray-400" />
              )}
            </button>

            {sourceDropdownOpen && !isUnregisteredEmail && (
              <div className="absolute z-10 w-full mt-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-md shadow-lg">
                <button
                  onClick={() => {
                    setSourceType(Visibility.PRIVATE)
                    setSourceDropdownOpen(false)
                  }}
                  className="w-full p-2 text-left flex items-center hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  <Shield className="w-4 h-4 mr-2 text-purple-500 dark:text-blue-400" />
                  <span className="text-sm text-gray-500 dark:text-gray-300 font-medium">
                    Private
                  </span>
                </button>
                <button
                  onClick={() => {
                    setSourceType(Visibility.PUBLIC)
                    setSourceDropdownOpen(false)
                  }}
                  className="w-full p-2 text-left flex items-center hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  <GlobeIcon className="w-4 h-4 mr-2 text-purple-500 dark:text-blue-400" />
                  <span className="text-sm text-gray-500 dark:text-gray-300 font-medium">
                    Public
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* Arrow */}
          <div className="flex justify-center items-center">
            <ArrowRightIcon className="w-5 h-5 text-gray-500 dark:text-gray-400 flex-shrink-0" />
          </div>

          {/* Destination dropdown */}
          <div className="relative flex-1">
            <button
              onClick={() => setDestinationDropdownOpen(!destinationDropdownOpen)}
              disabled={isLoading || isUnregisteredEmail}
              className={`w-full p-2 flex items-center justify-between bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-md text-gray-500 dark:text-gray-300 ${
                isUnregisteredEmail ? "opacity-80 cursor-not-allowed" : ""
              }`}
            >
              <div className="flex items-center">
                {destinationType === Visibility.PRIVATE ? (
                  <Shield className="w-4 h-4 mr-2 text-purple-500 dark:text-blue-400" />
                ) : (
                  <GlobeIcon className="w-4 h-4 mr-2 text-purple-500 dark:text-blue-400" />
                )}
                <span className="text-sm font-medium">
                  {destinationType === Visibility.PRIVATE ? "Private" : "Public"}
                </span>
              </div>
              {!isUnregisteredEmail && (
                <ChevronDown className="w-4 h-4 text-gray-500 dark:text-gray-400" />
              )}
            </button>

            {destinationDropdownOpen && !isUnregisteredEmail && (
              <div className="absolute z-10 w-full mt-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-md shadow-lg">
                <button
                  onClick={() => {
                    setDestinationType(Visibility.PRIVATE)
                    setDestinationDropdownOpen(false)
                  }}
                  className="w-full p-2 text-left flex items-center hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  <Shield className="w-4 h-4 mr-2 text-purple-500 dark:text-blue-400" />
                  <span className="text-sm text-gray-500 dark:text-gray-300 font-medium">
                    Private
                  </span>
                </button>
                <button
                  onClick={() => {
                    setDestinationType(Visibility.PUBLIC)
                    setDestinationDropdownOpen(false)
                  }}
                  className="w-full p-2 text-left flex items-center hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  <GlobeIcon className="w-4 h-4 mr-2 text-purple-500 dark:text-blue-400" />
                  <span className="text-sm text-gray-500 dark:text-gray-300 font-medium">
                    Public
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Show message when email has no address - moved above AddressInput */}
        {(showPaymentLinkInfo ||
          (recipient.label &&
            recipient.label.includes("@") &&
            (!recipient.value || recipient.value === "" || recipient.value === "..."))) && (
          <div className="p-2 text-xs rounded-md bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 flex items-center">
            <Mail className="h-3 w-3 mr-2 flex-shrink-0" />
            <span>Payment to unregistered emails can only be sent from private to private.</span>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-sm font-bold text-gray-500 dark:text-gray-400">Recipient</p>
        <div>
          <AddressInput
            value={recipient}
            onChange={setRecipient}
            disabled={isLoading || isEmailLookupLoading}
            placeholder="e.g. Account 1 or email@example.com"
            onSuggestionSelect={onSuggestionSelect}
            isValidating={isValidatingContact}
          />

          {/* Display email lookup with automatic checking */}
          {isEmailRecipient && (
            <div className="mt-2">
              {isEmailLookupLoading ? (
                <div className="flex items-center text-sm text-gray-500 dark:text-gray-400">
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Checking email...
                </div>
              ) : null}
              {isValidatingContact ? (
                <div className="flex items-center text-sm text-gray-500 dark:text-gray-400">
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Validating contact address...
                </div>
              ) : null}
            </div>
          )}

          {/* Address update notification */}
          {addressUpdatedInfo && (
            <div className="mt-1 text-xs text-gray-600 dark:text-gray-400 pl-2">
              Address updated: {addressUpdatedInfo.oldAddress.slice(0, 6)}...
              {addressUpdatedInfo.oldAddress.slice(-4)} →{" "}
              {addressUpdatedInfo.newAddress.slice(0, 6)}...
              {addressUpdatedInfo.newAddress.slice(-4)}
            </div>
          )}

          {/* Other content when not an unregistered email */}
          {!(
            recipient.label &&
            recipient.label.includes("@") &&
            (!recipient.value || recipient.value === "" || recipient.value === "...")
          ) &&
            recipient.label !== recipient.value &&
            !isEmailRecipient && (
              <div className="flex justify-end mr-2 -mb-4">
                <div className="text-xs text-gray-500 text-end dark:text-gray-400">
                  {shortenAddress(recipient.value)}
                </div>
                <CopyIconButton size={3} text={recipient.value} />
              </div>
            )}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-sm font-bold text-gray-500 dark:text-gray-400">Amount</p>
        <div className="space-y-1">
          <input
            type="text"
            placeholder="e.g. 10"
            value={amount}
            onChange={handleAmountChange}
            disabled={isLoading}
            className={cn(
              "w-full p-2 border rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:border-purple-500 dark:focus:border-blue-500",
              amountError
                ? "border-red-500 dark:border-red-500 focus:ring-red-500 dark:focus:ring-red-500"
                : "border-gray-300 dark:border-gray-600 focus:ring-purple-500 dark:focus:ring-blue-500",
            )}
          />
          {amount && !amountError && (
            <p className="text-xs text-gray-500 dark:text-gray-400 pl-1">≈ ${dollarValue}</p>
          )}
          {amountError && (
            <p className="text-xs text-red-500 dark:text-red-400 pl-1">{amountError}</p>
          )}
        </div>
      </div>

      {isSelfTransfer && selectedAsset && (
        <>
          {sourceType === destinationType ? (
            <div className="text-sm text-center text-red-600 dark:text-red-500">
              Invalid transaction type. When sending to yourself, you must transfer between
              different balance types (private ↔ public).
            </div>
          ) : (
            <div className="text-sm text-center text-green-600 dark:text-green-500">
              By specifying the current account as the recipient <br />
              you will transfer {amount} {selectedAsset.symbol} from <strong>{sourceType}</strong>{" "}
              balance to <strong>{destinationType}</strong> balance
            </div>
          )}
        </>
      )}
    </div>
  )
}
