import cn from "classnames"
import { useEffect, useState } from "react"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  XIcon,
  Shield,
  GlobeIcon,
  Loader2,
  ArrowRightIcon,
  HelpCircle,
  ChevronDown,
  Mail,
} from "lucide-react"
import { AztecAddress } from "@aztec/aztec.js"
import {
  EmailPaymentActionEnum,
  getPaymentOptions,
  QueueStatus,
  TokenActionEnum,
  TokenTransactionResult,
  Visibility,
} from "@obsidion/sdk"
import { compAddrToAztecAddrStr, shortenAddress } from "src/utils"
import {
  useAccountContext,
  useAssetContext,
  useUIConfigContext,
  useNetworkContext,
  usePaymentLinkContext,
} from "src/contexts"
import { Asset, TokenAction, TokenInTxService } from "src/types"
import { TransactionStore, TransactionQueueManager, TransactionService } from "src/backend"
import {
  usePayToEmail,
  useAutoEmailLookup,
  EMAIL_REGEX,
  useEmail,
  useServiceStatus,
  useTokenAction,
} from "src/hooks"
import { AddressInput, CopyIconButton, AssetDropdown } from "."

const DEBOUNCE_TIME = 750

// Define a proper interface for email lookup status
interface EmailLookupStatus {
  success: boolean
  message: string
  address?: string
}

function SendComponent({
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
                {sourceType === "private" ? (
                  <Shield className="w-4 h-4 mr-2 text-purple-500 dark:text-blue-400" />
                ) : (
                  <GlobeIcon className="w-4 h-4 mr-2 text-purple-500 dark:text-blue-400" />
                )}
                <span className="text-sm font-medium">
                  {sourceType === "private" ? "Private" : "Public"}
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
                {destinationType === "private" ? (
                  <Shield className="w-4 h-4 mr-2 text-purple-500 dark:text-blue-400" />
                ) : (
                  <GlobeIcon className="w-4 h-4 mr-2 text-purple-500 dark:text-blue-400" />
                )}
                <span className="text-sm font-medium">
                  {destinationType === "private" ? "Private" : "Public"}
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

type SendTokenInput = {
  sourceType: Visibility
  destinationType: Visibility
  recipient: { label: string; value: string }
  amount: string
}

export function AssetDetails({ onClose }: { onClose: () => void }) {
  const { selectedAction, updateSelectedAction } = useUIConfigContext()
  const { obsidionAccount } = useAccountContext()
  const { pxe } = useNetworkContext()
  const {
    loadAssets,
    selectedAsset,
    saveSelectedAsset,
    assets,
    tokenService,
    abortBalanceLoading,
  } = useAssetContext()
  const { autoAddEmailRecipient, validateAndUpdateEmailContact } = useEmail()

  const { sendTxHash, isLoading, error, setError, setSendTxHash, sendToken } = useTokenAction(
    tokenService ?? null,
  )
  const { payToEmailService, sendPaylinkEmail } = usePayToEmail()
  const [queueId, setQueueId] = useState<string | null>(null)

  // Get the showPaymentLinkModal function from context
  const { showPaymentLinkModal } = usePaymentLinkContext()

  // Email payment state variables
  const [success, setSuccess] = useState(false)

  const transactionService = TransactionService.getInstance()

  // Use the service status hook to track transaction progress
  useServiceStatus(tokenService, queueId)
  useServiceStatus(payToEmailService, queueId)

  const [isSelfTransfer, setIsSelfTransfer] = useState<boolean>(false)
  const [sourceType, setSourceType] = useState<Visibility>(Visibility.PRIVATE)
  const [destinationType, setDestinationType] = useState<Visibility>(Visibility.PRIVATE)
  const [amount, setAmount] = useState<string>("")
  const [amountError, setAmountError] = useState<string>()
  const [selfTransferError, setSelfTransferError] = useState<string>()
  const [recipient, setRecipient] = useState<{ label: string; value: string }>({
    label: "",
    value: "",
  })

  // Track the original email for auto-add functionality
  const [originalEmail, setOriginalEmail] = useState<string>("")

  // Persist email lookup status for auto-add even after recipient gets converted
  const [persistedEmailLookupStatus, setPersistedEmailLookupStatus] =
    useState<EmailLookupStatus | null>(null)

  // Add validation tracking state
  const [isValidatingContact, setIsValidatingContact] = useState(false)
  const [addressUpdatedInfo, setAddressUpdatedInfo] = useState<{
    oldAddress: string
    newAddress: string
  } | null>(null)

  // Get the global singleton instance instead of creating a new one
  const transactionQueueService = TransactionQueueManager.getInstance()

  // // Initialize TransactionStore
  // useEffect(() => {
  //   TransactionStore.initialize()
  // }, [])

  // Check if recipient input is an email address
  const isEmailRecipient = EMAIL_REGEX.test(recipient.value)

  // Use auto email lookup hook with 750ms debouncing
  const { isLooking: isEmailLookupLoading, lookupResult: autoLookupResult } = useAutoEmailLookup(
    recipient.value,
    DEBOUNCE_TIME,
  )

  // Convert auto lookup result to the expected format
  const emailLookupStatus: EmailLookupStatus | null = autoLookupResult
    ? {
        success: autoLookupResult.success,
        message: autoLookupResult.message,
        address: autoLookupResult.address,
      }
    : null

  // Update recipient when auto lookup finds an address
  useEffect(() => {
    if (
      autoLookupResult?.success &&
      autoLookupResult.address &&
      isEmailRecipient &&
      recipient.value !== autoLookupResult.address &&
      !addressUpdatedInfo // Don't override if we just updated from address book validation
    ) {
      const email = recipient.value
      // Store the original email before replacing with address
      setOriginalEmail(email)

      // Persist the successful lookup status for auto-add later
      setPersistedEmailLookupStatus({
        success: true,
        message: autoLookupResult.message,
        address: autoLookupResult.address,
      })

      setRecipient({
        label: `${email} (${shortenAddress(autoLookupResult.address)})`,
        value: autoLookupResult.address,
      })
    }
  }, [autoLookupResult, isEmailRecipient, recipient.value, addressUpdatedInfo])

  useEffect(() => {
    if (typeof window !== "undefined") {
      const storedConfig = localStorage.getItem("obsidion_send_token_input")
      if (storedConfig) {
        const config = JSON.parse(storedConfig)
        if (config.sourceType) setSourceType(config.sourceType)
        if (config.destinationType) setDestinationType(config.destinationType)
        setRecipient(config.recipient)
        setAmount(config.amount)
      }
    }
  }, [])

  useEffect(() => {
    if (!selectedAsset || !amount) {
      setAmountError(undefined)
      return
    }

    const parsedAmount = parseFloat(amount)
    if (isNaN(parsedAmount)) {
      return
    }

    if (parsedAmount === 0) {
      setAmountError("Amount must be greater than 0")
      return
    }

    const availableBalance =
      sourceType === "private" ? selectedAsset.privateBalance : selectedAsset.publicBalance
    if (parsedAmount > availableBalance) {
      setAmountError(`Insufficient ${sourceType} balance`)
    } else {
      setAmountError(undefined)
    }
  }, [amount, sourceType, selectedAsset])

  useEffect(() => {
    if (
      sourceType !== undefined ||
      destinationType !== undefined ||
      recipient !== undefined ||
      amount !== undefined
    ) {
      saveSendTokenInput()
    }
  }, [sourceType, destinationType, recipient, amount])

  const saveSendTokenInput = () => {
    const sendTokenInput: SendTokenInput = {
      sourceType,
      destinationType,
      recipient,
      amount,
    }
    localStorage.setItem("obsidion_send_token_input", JSON.stringify(sendTokenInput))
  }

  useEffect(() => {
    if (!obsidionAccount || !recipient.value) return
    const address = obsidionAccount.getAddress().toString()

    if (address === recipient.value) {
      setIsSelfTransfer(true)
      // Check if it's an invalid self-transfer (private-to-private or public-to-public)
      if (sourceType === destinationType) {
        setSelfTransferError(
          "Invalid transaction type. When sending to yourself, you must transfer between different balance types (private ↔ public).",
        )
      } else {
        setSelfTransferError(undefined)
      }
    } else {
      setIsSelfTransfer(false)
      setSelfTransferError(undefined)
    }
  }, [obsidionAccount, recipient, sourceType, destinationType])

  // Add effect to force private-to-private for unregistered emails
  useEffect(() => {
    // If recipient is an email and it's not registered, force private-to-private
    if (isEmailRecipient && emailLookupStatus !== null && !emailLookupStatus.success) {
      setSourceType(Visibility.PRIVATE)
      setDestinationType(Visibility.PRIVATE)
    }
  }, [isEmailRecipient, emailLookupStatus])

  // Clear address update info when recipient changes
  useEffect(() => {
    setAddressUpdatedInfo(null)
  }, [recipient.value])

  // Handle suggestion selection with validation for emails
  const handleSuggestionSelect = async (suggestion: { label: string; value: string }) => {
    // Check if the suggestion contains an email
    const emailMatch = suggestion.label.match(/\(([^)]+@[^)]+)\)/)
    const email = emailMatch ? emailMatch[1] : null

    if (email) {
      try {
        setIsValidatingContact(true)
        setAddressUpdatedInfo(null) // Clear any previous update info

        const validationResult = await validateAndUpdateEmailContact(email)

        if (validationResult.wasUpdated) {
          if (validationResult.address) {
            // Address was updated from registry
            setAddressUpdatedInfo({
              oldAddress: suggestion.value,
              newAddress: validationResult.address,
            })

            // Extract the name from the suggestion (before the email part)
            const nameMatch = suggestion.label.match(/^([^(]+)/)
            const name = nameMatch ? nameMatch[1].trim() : email.split("@")[0]

            // Update the recipient with the new address and properly formatted label
            setRecipient({
              label: `${name} (${email})`,
              value: validationResult.address,
            })
            // Return early to prevent AutocompleteInput from overwriting our updated state
            return
          } else {
            // Email is no longer linked to an address - keep email but clear address
            // Extract the name from the suggestion (before the email part)
            const nameMatch = suggestion.label.match(/^([^(]+)/)
            const name = nameMatch ? nameMatch[1].trim() : email.split("@")[0]

            setRecipient({
              label: `${name} (${email})`,
              value: "", // Clear the address but keep the email visible
            })
            return
          }
        } else if (validationResult.success && validationResult.address) {
          // Address is current and matches registry
          console.log(`Email contact address is up to date for ${email}`)
        } else if (!validationResult.success) {
          // Email not found in registry at all
          console.log(`Email ${email} not found in registry`)
        }
      } catch (error) {
        console.warn("Failed to validate email contact:", error)
        // Don't show error to user for this background validation
      } finally {
        setIsValidatingContact(false)
      }
    }

    // If no address update occurred, allow AutocompleteInput to handle the selection normally
    setRecipient(suggestion)
  }

  const handleReset = () => {
    setRecipient({ label: "", value: "" })
    setAmount("")
    setSourceType(Visibility.PRIVATE)
    setDestinationType(Visibility.PRIVATE)
    setError(undefined)
    setAmountError(undefined)
    setSelfTransferError(undefined)
    setSendTxHash(undefined)
    setOriginalEmail("")
    setPersistedEmailLookupStatus(null)
    setAddressUpdatedInfo(null)
    setIsValidatingContact(false)

    // Clear from localStorage
    localStorage.removeItem("obsidion_send_token_input")
  }

  const handleCloseAndReset = () => {
    onClose()
    updateSelectedAction(undefined)
    saveSelectedAsset(undefined)
    handleReset()
  }

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        handleCloseAndReset()
      }
    }
    window.addEventListener("keydown", handleEscape)
    return () => window.removeEventListener("keydown", handleEscape)
  }, [onClose])

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value
    if (value === "" || /^\d*\.?\d*$/.test(value)) {
      setAmount(value)
    }
  }

  const handleConfirm = async () => {
    console.log("recipient: ", recipient)

    await abortBalanceLoading()

    if (!tokenService) {
      setError("Token service not available")
      return
    }

    if (!selectedAsset) {
      setError("No asset selected")
      return
    }

    if (amountError || selfTransferError || parseFloat(amount) === 0) {
      return
    }

    // Enforce private-to-private for unregistered email payments
    if (isEmailRecipient && emailLookupStatus !== null && !emailLookupStatus.success) {
      if (sourceType !== Visibility.PRIVATE || destinationType !== Visibility.PRIVATE) {
        setSourceType(Visibility.PRIVATE)
        setDestinationType(Visibility.PRIVATE)
        setError("Payment links to unregistered emails require private-to-private transfers.")
        return
      }
    }

    // // Create a transaction queue item for better UX
    // const newQueueId = transactionQueueService.addToQueue(
    //   `Sending ${amount} ${selectedAsset.symbol}`,
    //   110000, // 2 min 10 minute estimated duration
    // )

    // Always close the modal as in the original behavior
    handleCloseAndReset()

    // transactionQueueService.updateStatus(newQueueId, QueueStatus.INITIALIZING, 10)

    let txResult: TokenTransactionResult | undefined
    let transactionType = "send"
    let newQueueId: string | undefined

    const currentAccount = obsidionAccount?.getAddress().toString()
    const email = isEmailRecipient ? recipient.value : ""

    try {
      setError(undefined)
      setSendTxHash(undefined)

      // TODO: replace below with usePayToEmail hook's sendPaymentToEmail
      // Handle email recipient differently than direct transfers
      if (isEmailRecipient) {
        // Create transaction queue item - estimated 30s for full process
        newQueueId = transactionService.startTrackingTx(EmailPaymentActionEnum.PAY, 240000)
        // Set the queue ID for status tracking with useServiceStatus
        setQueueId(newQueueId)

        if (!payToEmailService) {
          setError("Payment service not initialized")
          return
        }

        // Get payment options
        if (!pxe) {
          setError("PXE not initialized")
          return
        }
        const paymentOptions = await getPaymentOptions()

        // Use the escrow process for unregistered emails via the service
        const result = await payToEmailService.createPayToEmail(
          email,
          amount,
          selectedAsset,
          paymentOptions,
        )

        // Get the initial result data
        const {
          escrowSecret,
          senderAddress,
          partialAddress,
          email: resultEmail,
          tokenAddress: resultTokenAddress,
        } = result

        const txHash = (await result.txHash).toString()

        // Generate and store the payment link
        const paylink = payToEmailService.generatePaymentLink(
          escrowSecret,
          senderAddress,
          partialAddress,
          resultTokenAddress,
        )

        const usedToken = {
          symbol: selectedAsset.symbol,
          name: selectedAsset.name,
          address: selectedAsset.address,
          logo: selectedAsset.logo,
          amount: parseFloat(amount),
          decimals: selectedAsset.decimals,
          price: selectedAsset.price || 0,
          hasUnknownAmount: false,
        }

        transactionService.recordTransaction(newQueueId, txHash, EmailPaymentActionEnum.PAY, {
          token: { ...usedToken },
          recipient: email,
          escrowSecret,
          obsidionAccountAddress: senderAddress,
          partialAddress,
          tokenAddress: resultTokenAddress,
          paylink,
        })

        // // Create transaction record
        // TransactionStore.createEmailPaymentTransaction(
        //   newQueueId,
        //   txHash,
        //   "Pay To Email",
        //   {
        //     symbol: selectedAsset.symbol,
        //     name: selectedAsset.name,
        //     address: selectedAsset.address,
        //     logo: selectedAsset.logo,
        //     amount: parseFloat(amount),
        //     decimals: selectedAsset.decimals,
        //     price: selectedAsset.price || 0,
        //   },
        //   resultEmail,
        //   escrowSecret,
        //   senderAddress,
        //   partialAddress,
        //   resultTokenAddress,
        //   paylink,
        // )

        // const paymentData = {
        //   escrowSecret,
        //   obsidionAccountAddress: senderAddress,
        //   partialAddress,
        //   generatedPaylink: paylink,
        //   timestamp: Date.now(),
        //   recipientEmail: email,
        //   amount: amount,
        //   assetSymbol: selectedAsset.symbol,
        //   assetPrice: selectedAsset.price || 0,
        // }

        // // mark as being mined
        // transactionQueueService.updateStatus(newQueueId, "mining", 80, undefined, txHash)

        // Wait for the transaction to complete
        await result.txPromise

        // // Update status to completed
        // transactionQueueService.updateStatus(newQueueId, "success", 100, undefined, txHash)

        // Update transaction with completion information
        // TransactionStore.updateTransactionCompletion(newQueueId, "success", Date.now())

        transactionService.completeTransaction(newQueueId, QueueStatus.SUCCESS, txHash)

        // Note: We don't auto-add unregistered emails to the address book
        // since they don't have a real address until they claim the payment
        const networkId = (await (await pxe.getBlock(1))?.hash())?.toString() || ""

        // Show the payment link in a separate modal
        if (showPaymentLinkModal) {
          //send the email
          let emailSent = false
          const result = await sendPaylinkEmail(email, paylink, txHash, networkId)
          if (result) {
            emailSent = true
          }

          showPaymentLinkModal(
            {
              paymentLink: paylink,
              email: email,
              amount: amount,
              symbol: selectedAsset.symbol,
              price: selectedAsset.price || 0,
            },
            emailSent,
          )
        }
      } else {
        newQueueId = transactionService.startTrackingTx(TokenActionEnum.SEND, 240000)
        // Set the queue ID for status tracking with useServiceStatus
        setQueueId(newQueueId)

        // Regular token transfer handling (existing code)
        // Determine transaction type based on source, destination, and if it's a self-transfer
        if (currentAccount === recipient.value) {
          if (sourceType === Visibility.PUBLIC && destinationType === Visibility.PRIVATE) {
            transactionType = "shield"
          } else if (sourceType === Visibility.PRIVATE && destinationType === Visibility.PUBLIC) {
            transactionType = "unshield"
          }
        }

        const recipientAddress = AztecAddress.isAddress(recipient.value)
          ? recipient.value
          : await compAddrToAztecAddrStr(recipient.value)

        const selectedToken = {
          address: selectedAsset.address,
          name: selectedAsset.name,
          symbol: selectedAsset.symbol,
          decimals: selectedAsset.decimals,
        }

        // transactionQueueService.updateStatus(newQueueId, "proving and sending", 40)
        console.log("recipientAddress: ", recipientAddress)

        // Now use the single sendToken method with source and destination types
        txResult = await sendToken(
          selectedToken,
          recipientAddress,
          amount,
          sourceType,
          destinationType,
        )

        if (!txResult) {
          return
        }

        const txHash = (await txResult.txHash).toString()
        setSendTxHash(txHash)

        // Add token transaction to account storage
        // TransactionStore.addTokenTransaction(
        //   transactionType as TokenAction,
        //   {
        //     address: selectedAsset.address,
        //     name: selectedAsset.name,
        //     symbol: selectedAsset.symbol,
        //     decimals: selectedAsset.decimals,
        //     logo: selectedAsset.logo,
        //     amount: Number(amount),
        //     price: selectedAsset.price,
        //   } as TokenInTxService,
        //   "success",
        //   txHash,
        //   recipient.value,
        //   newQueueId, // Add queue ID here
        // )

        // transactionQueueService.updateStatus(newQueueId, "mining", 80, undefined, txHash)

        // Wait for full transaction result first
        const finalResult = await txResult.txPromise

        // // Update transaction with completion information with the correct timestamp
        // TransactionStore.updateTransactionCompletion(newQueueId, "success", Date.now())

        // transactionQueueService.updateStatus(newQueueId, "success", 100, undefined, txHash)
        transactionService.completeTransaction(newQueueId, QueueStatus.SUCCESS, finalResult.txHash)
      }

      if (
        originalEmail &&
        persistedEmailLookupStatus?.success &&
        persistedEmailLookupStatus.address
      ) {
        autoAddEmailRecipient(originalEmail, persistedEmailLookupStatus.address)
      } else {
        console.log("Auto-add condition failed")
      }

      loadAssets(true)
    } catch (error) {
      console.error("Transaction error:", error)
      // const completionTime = Date.now()
      setError("Transaction failed: " + (error instanceof Error ? error.message : "Unknown error"))

      // Mark completion for failed transaction with the correct timestamp
      // TransactionStore.updateTransactionCompletion(newQueueId, "failed", completionTime)

      // transactionQueueService.updateStatus(
      //   newQueueId,
      //   "failed",
      //   100,
      //   error instanceof Error ? error.message : "Transaction failed",
      // )
      transactionService.completeTransaction(
        newQueueId!, // temp
        QueueStatus.FAILED,
        undefined,
        error instanceof Error ? error.message : "Unknown error",
      )
    }
  }

  if (!selectedAsset) {
    return null
  }

  return (
    <>
      <div
        className="fixed inset-0 bg-black bg-opacity-25 transition-opacity"
        onClick={() => {
          handleCloseAndReset()
        }}
      />
      <div className="fixed inset-y-0 right-0 w-full sm:w-[400px] bg-white dark:bg-gray-900 shadow-xl transform transition-transform duration-300 ease-in-out overflow-y-auto">
        <div className="h-full flex flex-col p-6">
          <div className="flex justify-between items-center mb-6">
            <p className="text-xl font-semibold text-gray-900 dark:text-gray-100">Send Asset</p>
            <button
              onClick={handleCloseAndReset}
              className="ml-4 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
              aria-label="Close"
            >
              <XIcon className="w-6 h-6" />
            </button>
          </div>

          {!isLoading && !sendTxHash && !error && (
            <>
              <div className="flex flex-col gap-2 mb-1">
                <p className="text-sm font-bold text-gray-500 dark:text-gray-400">Pick an asset</p>
                <AssetDropdown
                  selectedAsset={selectedAsset}
                  assets={assets}
                  onAssetSelect={saveSelectedAsset}
                />
              </div>

              <div className="space-y-1 mb-4 flex items-center justify-between">
                <div className="text-xs font-light text-gray-500 dark:text-gray-400">
                  ${selectedAsset.price.toFixed(2)}
                </div>
                <div
                  className={cn(
                    "text-xs flex items-center",
                    selectedAsset.change >= 0
                      ? "text-green-500 dark:text-green-400"
                      : "text-red-500 dark:text-red-400",
                  )}
                >
                  {selectedAsset.change >= 0 ? (
                    <ArrowUpIcon className="w-3 h-3 mr-[2px]" />
                  ) : (
                    <ArrowDownIcon className="w-3 h-3 mr-[2px]" />
                  )}
                  ${(selectedAsset.changeAmount || 0).toFixed(2)} (
                  {(selectedAsset.change || 0).toFixed(2)}%)
                </div>
              </div>

              <div className="mb-8">
                <p className="text-sm font-bold text-gray-500 dark:text-gray-400 mb-1">Balances</p>
                <div className="flex flex-col gap-3">
                  <div className="flex gap-2 justify-between">
                    <div className="flex gap-2 items-center justify-between w-full">
                      <p className="text-sm text-primary/80 font-semibold dark:text-white">
                        {selectedAsset.balance.toFixed(2)} {selectedAsset.symbol}
                      </p>
                      <p className="text-[10px] text-gray-400">
                        ${(selectedAsset.balance * selectedAsset.price).toFixed(2)}
                      </p>
                    </div>
                  </div>

                  <div className="w-full rounded-lg gap-2 flex">
                    {selectedAsset.privateBalance > 0 && (
                      <div
                        style={{
                          width: `${(
                            ((selectedAsset.privateBalance * selectedAsset.price) /
                              (selectedAsset.balance * selectedAsset.price || 1)) *
                            100
                          ).toFixed(2)}%`,
                          minWidth: "fit-content",
                        }}
                        className="bg-primary/80 dark:bg-blue-900 h-full rounded-lg flex items-center justify-between px-3 py-2 gap-2 font-semibold shadow-md relative overflow-hidden"
                      >
                        {sourceType === "private" && amount && (
                          <div
                            className="absolute inset-0 bg-white dark:bg-black opacity-40 transition-[width] duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)]"
                            style={{
                              width: `${Math.min(
                                100,
                                (parseFloat(amount) / selectedAsset.privateBalance) * 100,
                              )}%`,
                            }}
                          />
                        )}
                        <div className="flex flex-col relative z-10">
                          <p className="text-white text-sm">
                            ${(selectedAsset.privateBalance * selectedAsset.price).toFixed(2)}
                          </p>
                          <p className="text-[10px] text-white/50">
                            {selectedAsset.privateBalance.toFixed(2)} {selectedAsset.symbol}
                          </p>
                        </div>
                        <Shield className="w-3 h-3 text-white flex-shrink-0 relative z-10" />
                      </div>
                    )}
                    {selectedAsset.publicBalance > 0 && (
                      <div
                        className="h-full flex-1 rounded-lg bg-[#F9F5FD] dark:bg-gray-700 flex items-center justify-between px-3 py-2 gap-2 font-semibold relative overflow-hidden"
                        style={{ minWidth: "fit-content" }}
                      >
                        {sourceType === "public" && amount && (
                          <div
                            className="absolute inset-0 bg-primary/80 dark:bg-gray-100 opacity-40 transition-[width] duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)]"
                            style={{
                              width: `${Math.min(
                                100,
                                (parseFloat(amount) / selectedAsset.publicBalance) * 100,
                              )}%`,
                            }}
                          />
                        )}
                        <GlobeIcon className="w-3 h-3 text-primary/80 dark:text-white flex-shrink-0 relative z-10" />
                        <div className="flex flex-col relative z-10">
                          <p className="text-primary/80 dark:text-white text-sm">
                            ${(selectedAsset.publicBalance * selectedAsset.price).toFixed(2)}
                          </p>
                          <p className="text-[10px] text-primary/50 dark:text-white/50">
                            {selectedAsset.publicBalance.toFixed(2)} {selectedAsset.symbol}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}

          {!isLoading && !sendTxHash && !error && (
            <div className="">
              <SendComponent
                sourceType={sourceType}
                setSourceType={setSourceType}
                destinationType={destinationType}
                setDestinationType={setDestinationType}
                isLoading={isLoading}
                recipient={recipient}
                setRecipient={setRecipient}
                amount={amount}
                handleAmountChange={handleAmountChange}
                isSelfTransfer={isSelfTransfer}
                selectedAsset={selectedAsset}
                amountError={amountError}
                selfTransferError={selfTransferError}
                emailLookupStatus={emailLookupStatus}
                isEmailLookupLoading={isEmailLookupLoading}
                isEmailRecipient={isEmailRecipient}
                onSuggestionSelect={handleSuggestionSelect}
                isValidatingContact={isValidatingContact}
                addressUpdatedInfo={addressUpdatedInfo}
              />
            </div>
          )}

          <div className="mt-auto">
            {selectedAction && (
              <>
                {!isLoading && !sendTxHash && !error && !success && (
                  <div className="flex justify-end gap-2">
                    <button
                      onClick={handleCloseAndReset}
                      className={`
                    flex-1 py-2 px-4 rounded-xl font-medium transition-colors
                    ${
                      isLoading
                        ? "bg-gray-300 dark:bg-gray-600 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                        : "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
                    }
                  `}
                    >
                      Close
                    </button>
                    <button
                      onClick={handleConfirm}
                      disabled={
                        !amount ||
                        !!amountError ||
                        !!selfTransferError ||
                        (!recipient.value && !isEmailRecipient) ||
                        (recipient.value === "..." && !isEmailRecipient) ||
                        isEmailLookupLoading ||
                        (isEmailRecipient && !emailLookupStatus?.success && !payToEmailService)
                      }
                      className={`
                    flex-1 py-2 px-4 rounded-xl font-medium text-white transition-colors
                    ${
                      isLoading ||
                      !amount ||
                      !!amountError ||
                      !!selfTransferError ||
                      (!recipient.value && !isEmailRecipient) ||
                      (recipient.value === "..." && !isEmailRecipient) ||
                      isEmailLookupLoading ||
                      (isEmailRecipient && !emailLookupStatus?.success && !payToEmailService)
                        ? "bg-purple-300 dark:bg-blue-500 dark:opacity-50 cursor-not-allowed"
                        : "bg-purple-500 hover:bg-purple-600 dark:bg-blue-500 dark:hover:bg-blue-600"
                    }
                  `}
                    >
                      Confirm
                    </button>
                  </div>
                )}
                {!isLoading && !sendTxHash && !!error && (
                  <div className="flex justify-end gap-2">
                    <button
                      onClick={handleReset}
                      className={`
                    flex-1 py-2 px-4 rounded-xl font-medium transition-colors
                    ${
                      isLoading
                        ? "bg-gray-300 dark:bg-gray-600 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                        : "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
                    }
                  `}
                    >
                      Try again
                    </button>
                    <button
                      onClick={handleCloseAndReset}
                      className={`
                    flex-1 py-2 px-4 rounded-xl font-medium text-white transition-colors
                    ${
                      isLoading
                        ? "bg-purple-300 dark:bg-blue-300 cursor-not-allowed"
                        : "bg-purple-500 hover:bg-purple-600 dark:bg-blue-500 dark:hover:bg-blue-600"
                    }
                  `}
                    >
                      Close
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </>
  )
}
