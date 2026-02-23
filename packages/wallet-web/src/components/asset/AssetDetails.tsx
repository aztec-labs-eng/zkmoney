import cn from "classnames"
import { useEffect, useState } from "react"
import { ArrowDownIcon, ArrowUpIcon, XIcon, Shield, GlobeIcon } from "lucide-react"
import { QueueStatus, TokenActionEnum, TokenTransactionResult, Visibility } from "@obsidion/sdk"
import {
  useAccountContext,
  useAssetContext,
  useUIConfigContext,
  useAztecContext,
  useEmailContext,
  compAddrToAztecAddrStr,
  shortenAddress,
  usePayToEmail,
  useAutoEmailLookup,
  EMAIL_REGEX,
  useTokenAction,
  getEstTime,
  TransactionService,
} from "@obsidion/front-core"
import { usePaymentLinkContext } from "src/contexts"
import { SendComponent, AssetDropdown } from "."
import { getEmailRegistryURL, GOOGLE_CLIENT_ID } from "src/utils"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import type { BlockNumber } from "@aztec/foundation/branded-types"

const DEBOUNCE_TIME = 750

// Define a proper interface for email lookup status
interface EmailLookupStatus {
  success: boolean
  message: string
  address?: string
}

type SendTokenInput = {
  sourceType: Visibility
  destinationType: Visibility
  recipient: { label: string; value: string }
  amount: string
}

export function AssetDetails() {
  const { selectedAction, updateSelectedAction } = useUIConfigContext()
  const { obsidionAccount } = useAccountContext()
  const { obsidionWallet } = useAztecContext()
  const aztecNode = obsidionWallet?.node
  const { loadAssets, selectedAsset, saveSelectedAsset, assets, tokenService } = useAssetContext()
  const { sendTxHash, isLoading, error, setError, setSendTxHash, sendToken } = useTokenAction(
    tokenService ?? null,
  )
  const { autoAddEmailRecipient, validateAndUpdateEmailContact } = useEmailContext()
  const { payToEmailService, sendPaylinkEmail, sendPaymentToEmail } = usePayToEmail()

  // Get the showPaymentLinkModal function from context
  const { showPaymentLinkModal } = usePaymentLinkContext()

  // Email payment state variables
  const [success, setSuccess] = useState(false)

  // Service status tracking is now handled automatically by TransactionService
  const transactionService = TransactionService.getInstance()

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

  // Check if recipient input is an email address
  const isEmailRecipient = EMAIL_REGEX.test(recipient.value)

  // Use auto email lookup hook with 750ms debouncing
  const { isLooking: isEmailLookupLoading, lookupResult: autoLookupResult } = useAutoEmailLookup(
    getEmailRegistryURL(),
    GOOGLE_CLIENT_ID,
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
      sourceType === Visibility.PRIVATE ? selectedAsset.privateBalance : selectedAsset.publicBalance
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

  const handleCloseAndReset = async () => {
    console.log("handleCloseAndReset...")
    await saveSelectedAsset(undefined)
    updateSelectedAction(undefined)
    handleReset()
  }

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value
    if (value === "" || /^\d*\.?\d*$/.test(value)) {
      setAmount(value)
    }
  }

  const handleConfirm = async () => {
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

    // Always close the modal as in the original behavior
    await handleCloseAndReset()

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

    // Handle email recipient differently than direct transfers
    if (isEmailRecipient) {
      const email = recipient.value
      // Enforce private-to-private for unregistered email payments
      if (emailLookupStatus !== null && !emailLookupStatus.success) {
        if (sourceType !== Visibility.PRIVATE || destinationType !== Visibility.PRIVATE) {
          setSourceType(Visibility.PRIVATE)
          setDestinationType(Visibility.PRIVATE)
          setError("Payment links to unregistered emails require private-to-private transfers.")
          return
        }
      }

      try {
        setError(undefined)
        setSendTxHash(undefined)

        if (!payToEmailService) {
          setError("Payment service not initialized")
          return
        }

        const result = await sendPaymentToEmail(email, amount, selectedAsset, false)
        const { txHash, paymentLink: paylink } = result

        // Show the payment link in a separate modal
        if (showPaymentLinkModal) {
          // // Get payment options
          if (!aztecNode) {
            setError("Aztec node not initialized")
            return
          }

          // Note: We don't auto-add unregistered emails to the address book
          // since they don't have a real address until they claim the payment
          const networkId =
            (await (await aztecNode.getBlock(1 as BlockNumber))?.hash())?.toString() || ""

          //send the email
          let emailSent = false
          const result = await sendPaylinkEmail(email, paylink!, txHash!, networkId)
          if (result) {
            emailSent = true
          }

          showPaymentLinkModal(
            {
              paymentLink: paylink!,
              email: email,
              amount: amount,
              symbol: selectedAsset.symbol,
              price: selectedAsset.price || 0,
            },
            emailSent,
          )

          if (
            originalEmail &&
            persistedEmailLookupStatus?.success &&
            persistedEmailLookupStatus.address
          ) {
            autoAddEmailRecipient(originalEmail, persistedEmailLookupStatus.address)
          } else {
            console.log("Auto-add condition not met")
          }
        }
      } catch (error) {
        console.error("Transaction error:", error)
        setError(
          "Transaction failed: " + (error instanceof Error ? error.message : "Unknown error"),
        )
      }
    } else {
      let transactionType = TokenActionEnum.SEND

      const newQueueId = await transactionService.startTrackingTx(
        transactionType as TokenActionEnum,
        await getEstTime(240000),
        tokenService,
      )

      try {
        setError(undefined)
        setSendTxHash(undefined)

        // Regular token transfer handling (existing code)
        // Determine transaction type based on source, destination, and if it's a self-transfer
        if (tokenService.account.getAddress().toString() === recipient.value) {
          if (sourceType === Visibility.PUBLIC && destinationType === Visibility.PRIVATE) {
            transactionType = TokenActionEnum.SHIELD
          } else if (sourceType === Visibility.PRIVATE && destinationType === Visibility.PUBLIC) {
            transactionType = TokenActionEnum.UNSHIELD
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

        // Now use the single sendToken method with source and destination types
        const txResult: TokenTransactionResult | undefined = await sendToken(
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

        transactionService.recordTransaction(
          newQueueId,
          txHash,
          transactionType as TokenActionEnum,
          {
            token: { ...usedToken },
            recipient: recipientAddress,
            tokenAddress: selectedAsset.address,
          },
        )

        // Wait for full transaction result first
        const finalResult = await txResult.txPromise

        transactionService.completeTransaction(newQueueId, QueueStatus.SUCCESS, finalResult.txHash)

        loadAssets({
          skipLocal: true,
          tokensToUpdateBalance: [selectedToken],
          onlyPrivateOrPublic:
            sourceType === Visibility.PRIVATE && destinationType === Visibility.PRIVATE
              ? Visibility.PRIVATE
              : sourceType === Visibility.PUBLIC && destinationType === Visibility.PUBLIC
              ? Visibility.PUBLIC
              : undefined,
          bypassLoadingCheck: true,
        })
      } catch (error) {
        console.error("Transaction error:", error)
        setError(
          "Transaction failed: " + (error instanceof Error ? error.message : "Unknown error"),
        )

        // Mark completion for failed transaction with the correct timestamp
        transactionService.completeTransaction(
          newQueueId!, // temp
          QueueStatus.FAILED,
          undefined,
          error instanceof Error ? error.message : "Unknown error",
        )
      }
    }
  }

  if (!selectedAsset) {
    return null
  }

  return (
    <>
      <div
        className="fixed inset-0 bg-black bg-opacity-25 transition-opacity"
        onClick={async () => {
          await handleCloseAndReset()
        }}
      />
      <div className="fixed inset-y-0 right-0 w-full sm:w-[400px] bg-white dark:bg-gray-900 shadow-xl transform transition-transform duration-300 ease-in-out overflow-y-auto">
        <div className="h-full flex flex-col p-6">
          <div className="flex justify-between items-center mb-6">
            <p className="text-xl font-semibold text-gray-900 dark:text-gray-100">Send Asset</p>
            <button
              onClick={async () => {
                await handleCloseAndReset()
              }}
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
                  onAssetSelect={(asset) => saveSelectedAsset(asset)}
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
                        {sourceType === Visibility.PRIVATE && amount && (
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
                      onClick={async () => {
                        await handleCloseAndReset()
                      }}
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
                      onClick={async () => {
                        await handleCloseAndReset()
                      }}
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
