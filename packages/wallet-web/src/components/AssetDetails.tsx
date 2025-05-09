import cn from "classnames"
import { useEffect, useState } from "react"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  XIcon,
  Shield,
  GlobeIcon,
  SquareArrowOutUpRight,
  AlertCircle,
  CheckCircle,
  Loader2,
  ArrowRightIcon,
  HelpCircle,
  ChevronDown,
  Copy,
  Share2,
  Mail,
  Coins,
  SendIcon,
} from "lucide-react"
import { AztecAddress, FieldsOf, TxReceipt, TxStatus } from "@aztec/aztec.js"
import { compAddrToAztecAddrStr, EXPLORER_URL, shortenAddress } from "src/utils"
import {
  useAccountContext,
  useAssetContext,
  useUIConfigContext,
  useNetworkContext,
} from "src/contexts"
import { Asset, TokenAction, TokenInTxService } from "src/types"
import { AccountStorage, TransactionService } from "src/backend"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { useEmail, usePayToEmail } from "src/hooks"
import { Loader, Error, Valid } from "./animated"
import { AddressInput, CopyIconButton } from "."
import { AssetDropdown } from "./AssetDropdown"
import { lookupEmailAddress, EmailLookupResult, EMAIL_REGEX } from "src/utils/emailUtils"
import { useServiceStatus } from "src/hooks"
import { TokenTransactionResult } from "@obsidion/kernel"
import { useTokenAction } from "src/hooks/useTokenAction"
import { getPaymentOptions } from "src/utils"
import { usePaymentLinkContext } from "src/contexts/PaymentLinkContext"

const DEBOUNCE_TIME = 2500

// Define a proper interface for email lookup status
interface EmailLookupStatus {
  success: boolean
  message: string
  address?: string
}

// Debounce function to delay execution
function debounce<T extends (...args: any[]) => any>(
  func: T,
  wait: number,
): (...args: Parameters<T>) => void {
  let timeout: ReturnType<typeof setTimeout> | null = null

  return function (...args: Parameters<T>) {
    if (timeout) clearTimeout(timeout)
    timeout = setTimeout(() => func(...args), wait)
  }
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
  isShieldOrUnshield,
  selectedAsset,
  amountError,
  emailLookupStatus,
  handleLookupEmail,
  lookupLoading,
  lastCheckedEmail,
  isEmailRecipient,
}: {
  sourceType: "public" | "private"
  setSourceType: (sourceType: "public" | "private") => void
  destinationType: "public" | "private"
  setDestinationType: (destinationType: "public" | "private") => void
  isLoading: boolean
  recipient: { label: string; value: string }
  setRecipient: (recipient: { label: string; value: string }) => void
  amount: string
  handleAmountChange: (e: React.ChangeEvent<HTMLInputElement>) => void
  isShieldOrUnshield: boolean
  selectedAsset: Asset
  amountError: string | undefined
  emailLookupStatus: EmailLookupStatus | null
  handleLookupEmail: (force?: boolean) => Promise<void>
  lookupLoading: boolean
  lastCheckedEmail: string
  isEmailRecipient: boolean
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
                    setSourceType("private")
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
                    setSourceType("public")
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
                    setDestinationType("private")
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
                    setDestinationType("public")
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

        {/* Payment link information message */}
        {showPaymentLinkInfo && (
          <div className="mt-2 p-2 text-xs rounded-md bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 flex items-center">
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
            disabled={isLoading || lookupLoading}
            placeholder="e.g. Account 1 or email@example.com"
          />

          {/* Display email lookup with manual check button only */}
          {isEmailRecipient && (
            <div className="mt-2">
              {lookupLoading ? (
                <div className="flex items-center text-sm text-gray-500 dark:text-gray-400">
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Checking email...
                </div>
              ) : (
                <button
                  onClick={() => handleLookupEmail(true)}
                  className="px-3 py-1 text-sm font-medium rounded-md bg-purple-100 dark:bg-blue-900 text-purple-700 dark:text-blue-300 hover:bg-purple-200 dark:hover:bg-blue-800 transition-colors w-full"
                >
                  Check Email Registry
                </button>
              )}
            </div>
          )}

          {emailLookupStatus && (
            <div
              className={`mt-2 p-2 text-sm rounded-md 
              ${
                emailLookupStatus.success
                  ? "bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300"
                  : "bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300"
              }`}
            >
              <div className="flex items-center">
                {emailLookupStatus.success ? (
                  <CheckCircle className="w-4 h-4 mr-2" />
                ) : (
                  <AlertCircle className="w-4 h-4 mr-2" />
                )}
                {emailLookupStatus.message}
              </div>
            </div>
          )}
        </div>

        {recipient.label !== recipient.value && !isEmailRecipient && (
          <div className="flex justify-end mr-2 -mb-4">
            <div className="text-xs text-gray-500 text-end dark:text-gray-400">
              {shortenAddress(recipient.value)}
            </div>
            <CopyIconButton size={3} text={recipient.value} />
          </div>
        )}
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

      {isShieldOrUnshield && selectedAsset && (
        <div className="text-sm text-center text-green-600 dark:text-green-500">
          By specifying the current account as the recipient <br />
          you will transfer {amount} {selectedAsset.symbol} from <strong>{sourceType}</strong>{" "}
          balance to <strong>{destinationType}</strong> balance
        </div>
      )}
    </div>
  )
}

type SendTokenInput = {
  sourceType: "public" | "private"
  destinationType: "public" | "private"
  recipient: { label: string; value: string }
  amount: string
}

export function AssetDetails({ onClose }: { onClose: () => void }) {
  const { selectedAction, updateSelectedAction } = useUIConfigContext()
  const { kernelAccount } = useAccountContext()
  const { pxe } = useNetworkContext()
  const {
    loadAssets,
    selectedAsset,
    saveSelectedAsset,
    assets,
    tokenService,
    abortBalanceLoading,
  } = useAssetContext()

  const { sendTxHash, isLoading, error, setError, setSendTxHash, sendToken } = useTokenAction(
    tokenService ?? null,
  )

  const { emailRegistryService } = useEmail()
  const { payToEmailService } = usePayToEmail()
  const [lookupLoading, setLookupLoading] = useState(false)
  const [emailLookupStatus, setEmailLookupStatus] = useState<EmailLookupStatus | null>(null)
  const [lastCheckedEmail, setLastCheckedEmail] = useState<string>("")
  const [queueId, setQueueId] = useState<string | null>(null)

  // Get the showPaymentLinkModal function from context
  const { showPaymentLinkModal } = usePaymentLinkContext()

  // Email payment state variables
  const [success, setSuccess] = useState(false)

  // Use the service status hook to track transaction progress
  useServiceStatus(tokenService, queueId)
  useServiceStatus(payToEmailService, queueId)

  const [isShieldOrUnshield, setIsShieldOrUnshield] = useState<boolean>(false)
  const [sourceType, setSourceType] = useState<"public" | "private">("private")
  const [destinationType, setDestinationType] = useState<"public" | "private">("private")
  const [amount, setAmount] = useState<string>("")
  const [amountError, setAmountError] = useState<string>()
  const [recipient, setRecipient] = useState<{ label: string; value: string }>({
    label: "",
    value: "",
  })

  // Get the global singleton instance instead of creating a new one
  const transactionQueueService = TransactionQueueService.getInstance()

  // Initialize TransactionService
  useEffect(() => {
    TransactionService.initialize()
  }, [])

  // Check if recipient input is an email address
  const isEmailRecipient = EMAIL_REGEX.test(recipient.value)

  // Handle email registry lookup
  const handleLookupEmail = async (force = false) => {
    // Skip if not an email, already checking, or we've already checked this email (unless force=true)
    if (
      !isEmailRecipient ||
      lookupLoading ||
      (lastCheckedEmail === recipient.value && !force) ||
      !kernelAccount
    ) {
      return
    }

    setLookupLoading(true)
    setEmailLookupStatus(null)

    try {
      const email = recipient.value
      // Store that we're checking this email
      setLastCheckedEmail(email)

      const result = await lookupEmailAddress(email, emailRegistryService, pxe, kernelAccount)

      if (result.success && result.address) {
        // Update the recipient with the found address
        setRecipient({
          label: `${email} (${shortenAddress(result.address)})`,
          value: result.address,
        })
      }

      setEmailLookupStatus(result)
    } finally {
      setLookupLoading(false)
    }
  }

  // Create a debounced version of the lookup function with a longer delay (1500ms)
  const debouncedLookupEmail = debounce(handleLookupEmail, DEBOUNCE_TIME)

  // Add useEffect to automatically check email when recipient changes
  useEffect(() => {
    if (recipient.value !== lastCheckedEmail && isEmailRecipient) {
      setEmailLookupStatus(null)
    }
  }, [recipient.value, lastCheckedEmail])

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
    if (!kernelAccount || !recipient.value) return
    const address = kernelAccount.getAddress().toString()

    if (address === recipient.value) {
      setIsShieldOrUnshield(true)
    } else {
      setIsShieldOrUnshield(false)
    }
  }, [kernelAccount, recipient])

  // Add effect to force private-to-private for unregistered emails
  useEffect(() => {
    // If recipient is an email and it's not registered, force private-to-private
    if (isEmailRecipient && emailLookupStatus !== null && !emailLookupStatus.success) {
      setSourceType("private")
      setDestinationType("private")
    }
  }, [isEmailRecipient, emailLookupStatus])

  const handleReset = () => {
    setRecipient({ label: "", value: "" })
    setAmount("")
    setSourceType("private")
    setDestinationType("private")
    setError(undefined)
    setSendTxHash(undefined)

    // Clear from localStorage
    localStorage.removeItem("obsidion_send_token_input")
  }

  const handleCloseAndReset = () => {
    onClose()
    updateSelectedAction(undefined)
    saveSelectedAsset(undefined)
    handleReset()
  }

  const handleClose = () => {
    onClose()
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

  const handleBack = () => {
    if (isLoading) return
    updateSelectedAction(undefined)
    handleReset()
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

    if (amountError || parseFloat(amount) === 0) {
      return
    }

    // Enforce private-to-private for unregistered email payments
    if (isEmailRecipient && emailLookupStatus !== null && !emailLookupStatus.success) {
      if (sourceType !== "private" || destinationType !== "private") {
        setSourceType("private")
        setDestinationType("private")
        setError("Payment links to unregistered emails require private-to-private transfers.")
        return
      }
    }

    // Create a transaction queue item for better UX
    const newQueueId = transactionQueueService.addToQueue(
      `Sending ${amount} ${selectedAsset.symbol}`,
      110000, // 2 min 10 minute estimated duration
    )

    // Set the queue ID for status tracking with useServiceStatus
    setQueueId(newQueueId)

    // Always close the modal as in the original behavior
    handleCloseAndReset()

    transactionQueueService.updateStatus(newQueueId, "initializing", 10)

    let txResult: TokenTransactionResult | undefined
    let transactionType = "send"

    const currentAccount = kernelAccount?.getAddress().toString()
    const email = isEmailRecipient ? recipient.value : ""

    try {
      setError(undefined)
      setSendTxHash(undefined)

      // Handle email recipient differently than direct transfers
      if (isEmailRecipient) {
        if (!payToEmailService) {
          setError("Payment service not initialized")
          return
        }

        // Get payment options
        if (!pxe) {
          setError("PXE not initialized")
          return
        }
        const paymentOptions = await getPaymentOptions(pxe)

        // Check if email is registered and we should send directly
        if (emailLookupStatus?.success && emailLookupStatus.address) {
          // Direct transfer to the registered address using the service
          const result = await payToEmailService.sendDirectToAddress(
            emailLookupStatus.address,
            amount,
            selectedAsset,
            email,
            paymentOptions,
          )

          // Create transaction record
          TransactionService.addTokenTransaction(
            "send",
            {
              symbol: selectedAsset.symbol,
              name: selectedAsset.name,
              address: selectedAsset.address,
              logo: selectedAsset.logo,
              amount: parseFloat(amount),
              decimals: selectedAsset.decimals,
              price: selectedAsset.price || 0,
            },
            "success",
            await result.txHash,
            emailLookupStatus.address,
            email,
          )

          // Update transaction with completion information
          TransactionService.updateTransactionCompletion(newQueueId, "success", Date.now())

          setSuccess(true)
          transactionQueueService.updateStatus(newQueueId, "success", 100)
        } else {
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

          // Create transaction record
          TransactionService.createEmailPaymentTransaction(
            newQueueId,
            txHash,
            "Pay To Email",
            {
              symbol: selectedAsset.symbol,
              name: selectedAsset.name,
              address: selectedAsset.address,
              logo: selectedAsset.logo,
              amount: parseFloat(amount),
              decimals: selectedAsset.decimals,
              price: selectedAsset.price || 0,
            },
            resultEmail,
            escrowSecret,
            senderAddress,
            partialAddress,
            resultTokenAddress,
            paylink,
          )

          // mark as being mined
          transactionQueueService.updateStatus(newQueueId, "mining", 80, undefined, txHash)

          const paymentData = {
            escrowSecret,
            kernelAccountAddress: senderAddress,
            partialAddress,
            generatedPaylink: paylink,
            timestamp: Date.now(),
            recipientEmail: email,
            amount: amount,
            assetSymbol: selectedAsset.symbol,
            assetPrice: selectedAsset.price || 0,
          }
          localStorage.setItem("obsidion_email_payment_data", JSON.stringify(paymentData))

          // Wait for the transaction to complete
          await result.txPromise

          // Update status to completed
          transactionQueueService.updateStatus(newQueueId, "success", 100, undefined, txHash)

          // Update transaction with completion information
          TransactionService.updateTransactionCompletion(newQueueId, "success", Date.now())

          // Show the payment link in a separate modal
          if (showPaymentLinkModal) {
            showPaymentLinkModal({
              paymentLink: paylink,
              email: email,
              amount: amount,
              symbol: selectedAsset.symbol,
              price: selectedAsset.price || 0,
            })
          }
        }
      } else {
        // Regular token transfer handling (existing code)
        // Determine transaction type based on source, destination, and if it's a self-transfer
        if (currentAccount === recipient.value) {
          if (sourceType === "public" && destinationType === "private") {
            transactionType = "shield"
          } else if (sourceType === "private" && destinationType === "public") {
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

        transactionQueueService.updateStatus(newQueueId, "proving and sending", 40)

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
        TransactionService.addTokenTransaction(
          transactionType as TokenAction,
          {
            address: selectedAsset.address,
            name: selectedAsset.name,
            symbol: selectedAsset.symbol,
            decimals: selectedAsset.decimals,
            logo: selectedAsset.logo,
            amount: Number(amount),
            price: selectedAsset.price,
          } as TokenInTxService,
          "success",
          txHash,
          recipient.value,
          newQueueId, // Add queue ID here
        )

        transactionQueueService.updateStatus(newQueueId, "mining", 80)

        // Wait for full transaction result first
        await txResult.txPromise

        // Update transaction with completion information with the correct timestamp
        TransactionService.updateTransactionCompletion(newQueueId, "success", Date.now())

        transactionQueueService.updateStatus(newQueueId, "success", 100, undefined, txHash)
      }

      loadAssets(true)
    } catch (error: any) {
      console.error("Transaction error:", error)
      const completionTime = Date.now()
      setError("Transaction failed: " + (error.message || "Unknown error"))

      // Mark completion for failed transaction with the correct timestamp
      TransactionService.updateTransactionCompletion(newQueueId, "failed", completionTime)

      transactionQueueService.updateStatus(
        newQueueId,
        "failed",
        100,
        error.message || "Transaction failed",
      )
    }
  }

  useEffect(() => {
    // Enable monitoring when component mounts
    TransactionService.enableMonitoring()

    // Cleanup: disable monitoring when component unmounts if no active transactions
    return () => {
      const queue = TransactionQueueService.getInstance().getQueue()
      if (queue.length === 0) {
        TransactionService.disableMonitoring()
      }
    }
  }, [])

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
                isShieldOrUnshield={isShieldOrUnshield}
                selectedAsset={selectedAsset}
                amountError={amountError}
                emailLookupStatus={emailLookupStatus}
                handleLookupEmail={handleLookupEmail}
                lookupLoading={lookupLoading}
                lastCheckedEmail={lastCheckedEmail}
                isEmailRecipient={isEmailRecipient}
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
                        !recipient.value ||
                        lookupLoading ||
                        (isEmailRecipient && !emailLookupStatus?.success && !payToEmailService)
                      }
                      className={`
                    flex-1 py-2 px-4 rounded-xl font-medium text-white transition-colors
                    ${
                      isLoading ||
                      !amount ||
                      !!amountError ||
                      !recipient.value ||
                      lookupLoading ||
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
