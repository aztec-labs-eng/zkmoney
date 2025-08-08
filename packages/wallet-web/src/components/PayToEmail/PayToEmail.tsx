import { useState, useEffect, useRef, useMemo, useCallback } from "react"
import {
  SendIcon,
  Loader2,
  Copy,
  Share2,
  CheckCircle,
  AlertCircle,
  Mail,
  Coins,
  GlassWater,
  Shield,
} from "lucide-react"
import { useAssetContext, useNetworkContext } from "src/contexts"
import cn from "classnames"
import { AssetDropdown } from "../AssetDropdown"
import { AddressEntry, Asset } from "src/types"
import {
  usePayToEmail,
  useServiceStatus,
  useAutoEmailLookup,
  EMAIL_REGEX,
  PaymentData,
  EscrowData,
  useAddressBookSuggestions,
  useEmail,
} from "src/hooks"
import { FaucetModal } from "../modals/FaucetModal"
import { FaucetService } from "src/backend"

export function PayToEmail() {
  const { assets, loadAssets, tokenService } = useAssetContext()
  const [selectedAsset, setSelectedAsset] = useState<Asset | null>(assets?.[0] || null)
  const [isFaucetModalOpen, setIsFaucetModalOpen] = useState(false)
  const [faucetService, setFaucetService] = useState<FaucetService | null>(null)
  const [isFaucetLoading, setIsFaucetLoading] = useState(false)
  const { pxe } = useNetworkContext()

  // Initialize faucet service when tokenService is available
  useEffect(() => {
    if (!tokenService) return
    const faucetService = new FaucetService(tokenService)
    setFaucetService(faucetService)
  }, [tokenService])

  // Group escrow-related state
  const [escrowData, setEscrowData] = useState<EscrowData>({
    escrowSecret: null,
    obsidionAccountAddress: null,
    partialAddress: "",
    tokenAddress: null,
    generatedPaylink: null,
  })

  // Group payment-related state
  const [paymentData, setPaymentData] = useState<PaymentData>({
    email: "",
    amount: "",
    sourceType: "private",
    destinationType: "private",
    recipient: { label: "", value: "" },
  })

  // Keep separate states for UI flags
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const [copiedPaylink, setCopiedPaylink] = useState(false)
  const [queueId, setQueueId] = useState<string | null>(null)
  const [selectedContact, setSelectedContact] = useState<AddressEntry | null>(null)
  const [showSuggestions, setShowSuggestions] = useState(false)
  const [selectedSuggestionIndex, setSelectedSuggestionIndex] = useState(-1)
  const [isValidatingContact, setIsValidatingContact] = useState(false)
  const [addressUpdatedInfo, setAddressUpdatedInfo] = useState<{
    oldAddress: string
    newAddress: string
  } | null>(null)
  const [emailSending, setEmailSending] = useState(false)
  const [emailSent, setEmailSent] = useState(false)
  const [emailError, setEmailError] = useState<string | null>(null)
  const [amountError, setAmountError] = useState<string | undefined>(undefined)

  // Refs
  const emailInputRef = useRef<HTMLInputElement>(null)

  const { payToEmailService, isProcessing, currentQueueId, sendPaymentToEmail, sendPaylinkEmail } =
    usePayToEmail()

  const { validateAndUpdateEmailContact } = useEmail()

  // Use auto email lookup hook with 750ms debouncing, only if not selected from contacts
  const { isLooking: isCheckingEmail, lookupResult: autoLookupResult } = useAutoEmailLookup(
    selectedContact ? "" : paymentData.email,
    750,
  )

  const emailSuggestionSort = useCallback((a: AddressEntry, b: AddressEntry) => {
    // Sort auto-added entries last
    if (a.autoAdded && !b.autoAdded) return 1
    if (!a.autoAdded && b.autoAdded) return -1
    return 0
  }, [])

  // Use the shared address book suggestions hook for email entries
  const { suggestions: emailSuggestions, hasSuggestions } = useAddressBookSuggestions({
    input: selectedContact ? "" : paymentData.email,
    emailsOnly: true,
    excludeExactMatches: true,
    maxResults: 5,
    customSort: emailSuggestionSort,
  })

  // Simple validation functions - no need for useMemo
  const isEmailRecipient = EMAIL_REGEX.test(paymentData.email)
  const amountValue = parseFloat(paymentData.amount) || 0
  const dollarValue = selectedAsset ? (amountValue * (selectedAsset.price || 0)).toFixed(2) : "0.00"

  // Reset contact when email changes
  useEffect(() => {
    if (selectedContact && paymentData.email !== selectedContact.email) {
      setSelectedContact(null)
      setAddressUpdatedInfo(null)
    }
  }, [paymentData.email, selectedContact])

  // Update suggestions display state based on hook results
  useEffect(() => {
    setShowSuggestions(hasSuggestions)
    setSelectedSuggestionIndex(-1)
  }, [hasSuggestions])

  // Handle clicking outside to close suggestions
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (emailInputRef.current && !emailInputRef.current.contains(event.target as Node)) {
        setShowSuggestions(false)
        setSelectedSuggestionIndex(-1)
      }
    }

    document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [])

  // Validation helper
  const validateInput = () => {
    if (!paymentData.email) {
      setError("Please enter an email address")
      return false
    }

    if (
      !paymentData.amount ||
      isNaN(parseFloat(paymentData.amount)) ||
      parseFloat(paymentData.amount) <= 0
    ) {
      setError("Please enter a valid amount")
      return false
    }

    if (amountError) {
      setError(amountError)
      return false
    }

    if (!selectedAsset) {
      setError("Please select an asset to send")
      return false
    }

    if (!payToEmailService) {
      setError("Payment service not initialized")
      return false
    }

    return true
  }

  // Handle suggestion selection with improved focus
  const selectSuggestion = async (suggestion: AddressEntry) => {
    if (suggestion.email) {
      // Ensure type safety in state update
      const email = suggestion.email // Guaranteed to be string at this point
      setPaymentData((prev) => ({
        ...prev,
        email,
        recipient: {
          label: email,
          value: email,
        },
      }))

      // Set initial contact
      setSelectedContact(suggestion)
      setShowSuggestions(false)
      setSelectedSuggestionIndex(-1)

      // Validate email contact address immediately when selected from address book
      if (suggestion.address) {
        try {
          setError(null) // Clear any previous errors
          setIsValidatingContact(true)
          const validationResult = await validateAndUpdateEmailContact(suggestion.email)

          if (validationResult.wasUpdated) {
            if (validationResult.address) {
              // Address was updated from registry
              const updatedContact = {
                ...suggestion,
                address: validationResult.address,
              }
              setSelectedContact(updatedContact)

              // Show user-friendly notification about the address update
              setAddressUpdatedInfo({
                oldAddress: suggestion.address,
                newAddress: validationResult.address,
              })

              console.log(
                `Email contact address was updated for ${suggestion.email}: ${suggestion.address} → ${validationResult.address}`,
              )
            } else {
              // Email is no longer linked to an address - keep selection but update contact
              const updatedContact = {
                ...suggestion,
                address: "", // Clear the address but keep the contact
              }
              setSelectedContact(updatedContact)

              console.log(
                `Email contact ${suggestion.email} is no longer linked to an address, but can still receive paylinks`,
              )
            }
          } else if (validationResult.success && validationResult.address) {
            // Address is current and matches registry
            console.log(`Email contact address is up to date for ${suggestion.email}`)
          } else if (!validationResult.success) {
            // Email not found in registry at all
            console.log(`Email ${suggestion.email} not found in registry`)
          }
        } catch (error) {
          console.warn("Failed to validate email contact:", error)
          // Don't show error to user for this background validation
        } finally {
          setIsValidatingContact(false)
        }
      }

      // Improved focus handling
      if (emailInputRef.current) {
        emailInputRef.current.focus()
        emailInputRef.current.setSelectionRange(email.length, email.length)
      }
    }
  }

  // Reset all state
  const resetState = () => {
    setPaymentData({
      email: "",
      amount: "",
      sourceType: "private",
      destinationType: "private",
      recipient: { label: "", value: "" },
    })
    setEscrowData({
      escrowSecret: null,
      obsidionAccountAddress: null,
      partialAddress: "",
      tokenAddress: null,
      generatedPaylink: null,
    })
    setError(null)
    setSuccess(false)
    setSelectedContact(null)
    setSelectedSuggestionIndex(-1)
    setAddressUpdatedInfo(null)
    setEmailSending(false)
    setEmailSent(false)
    setEmailError(null)
    setAmountError(undefined)
    localStorage.removeItem("obsidion_send_token_input")
  }

  // Add a ref to track if we've attempted to load assets
  const hasAttemptedLoad = useRef(false)

  // Connect to service status if queueId exists
  useServiceStatus(payToEmailService, queueId || currentQueueId)

  // Add effect to update selectedAsset when assets are loaded
  useEffect(() => {
    if (tokenService && (!assets || assets.length === 0) && !hasAttemptedLoad.current) {
      // Mark that we've attempted to load assets to prevent infinite loops
      hasAttemptedLoad.current = true

      // If assets are empty or null, try to load them
      loadAssets()
    } else if (assets && assets.length > 0 && !selectedAsset) {
      setSelectedAsset(assets[0])
      console.log("Setting initial selectedAsset:", assets[0].symbol)
    }
  }, [tokenService, assets, selectedAsset])

  // Clear any previous status when email changes (no longer needed with auto-lookup)
  useEffect(() => {
    // The auto-lookup hook handles status clearing automatically
  }, [paymentData.email])

  // Validate amount against available balance
  useEffect(() => {
    if (!selectedAsset || !paymentData.amount) {
      setAmountError(undefined)
      return
    }

    const parsedAmount = parseFloat(paymentData.amount)
    if (isNaN(parsedAmount)) {
      return
    }

    if (parsedAmount === 0) {
      setAmountError("Amount must be greater than 0")
      return
    }

    const availableBalance = selectedAsset.privateBalance || 0
    if (parsedAmount > availableBalance) {
      setAmountError(
        `Insufficient balance. Available: ${availableBalance.toFixed(2)} ${selectedAsset.symbol}`,
      )
    } else {
      setAmountError(undefined)
    }
  }, [paymentData.amount, selectedAsset])

  const handleSend = async () => {
    if (!validateInput()) return

    setLoading(true)
    setError(null)

    try {
      // Create the effective email lookup status for this transaction
      const effectiveEmailLookupStatus =
        selectedContact && selectedContact.address && selectedContact.address.trim() !== ""
          ? {
              success: true,
              message: `Using address from contacts: ${selectedContact.address.slice(
                0,
                6,
              )}...${selectedContact.address.slice(-4)}`,
              address: selectedContact.address,
            }
          : emailLookupStatus

      console.log(`Sending payment with recipient address: ${effectiveEmailLookupStatus?.address}`)

      // Use our enhanced hook function to send payment
      const result = await sendPaymentToEmail(
        paymentData.email,
        paymentData.amount,
        selectedAsset!,
        effectiveEmailLookupStatus?.success || false,
        effectiveEmailLookupStatus?.address || undefined,
      )

      if (!result.success) {
        throw new Error(result.error || "Failed to send payment")
      }

      // Set queue ID for service status tracking
      if (result.queueId) {
        setQueueId(result.queueId)
      }

      // Handle direct transfer to registered email
      if (effectiveEmailLookupStatus?.success && effectiveEmailLookupStatus.address) {
        setSuccess(true)
      }
      // Handle escrow process for unregistered email
      else if (
        result.escrowSecret &&
        result.senderAddress &&
        result.partialAddress &&
        result.tokenAddress
      ) {
        // Store escrow details for UI display
        setEscrowData({
          escrowSecret: result.escrowSecret,
          obsidionAccountAddress: result.senderAddress,
          partialAddress: result.partialAddress,
          tokenAddress: result.tokenAddress,
          generatedPaylink: result.paymentLink || null,
        })

        // Send paylink via email if we have a valid paylink
        if (result.paymentLink && result.txHash) {
          await sendEmail(paymentData.email, result.paymentLink, result.txHash)
        }

        setSuccess(true)

        loadAssets({
          skipLocal: true,
          tokensToUpdateBalance: selectedAsset
            ? [
                {
                  address: selectedAsset.address,
                  name: selectedAsset.name,
                  symbol: selectedAsset.symbol,
                  decimals: selectedAsset.decimals,
                },
              ]
            : [],
          onlyPrivateOrPublic: "private",
        })
      }
    } catch (err) {
      console.error("Failed to send payment:", err)
      setError("Failed to send payment. Please try again.")
      setEscrowData({
        escrowSecret: null,
        obsidionAccountAddress: null,
        partialAddress: "",
        tokenAddress: null,
        generatedPaylink: null,
      })
    } finally {
      setLoading(false)
    }
  }

  const copyToClipboard = async (text: string, setIsCopied: (copied: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(text)
      setIsCopied(true)
      setTimeout(() => setIsCopied(false), 2000)
    } catch (err) {
      console.error("Failed to copy text: ", err)
    }
  }

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value
    // Only allow numbers and a single decimal point
    if (value === "" || /^[0-9]*\.?[0-9]*$/.test(value)) {
      setPaymentData((prev) => ({ ...prev, amount: value }))
    }
  }

  // Handle email input with keyboard navigation
  const handleEmailKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showSuggestions || emailSuggestions.length === 0) return

    switch (e.key) {
      case "ArrowDown":
        e.preventDefault()
        setSelectedSuggestionIndex((prev) => (prev < emailSuggestions.length - 1 ? prev + 1 : 0))
        break
      case "ArrowUp":
        e.preventDefault()
        setSelectedSuggestionIndex((prev) => (prev > 0 ? prev - 1 : emailSuggestions.length - 1))
        break
      case "Enter":
        e.preventDefault()
        if (selectedSuggestionIndex >= 0) {
          selectSuggestion(emailSuggestions[selectedSuggestionIndex])
        }
        break
      case "Escape":
        setShowSuggestions(false)
        setSelectedSuggestionIndex(-1)
        break
    }
  }

  const handleSharePaylink = async () => {
    const link = escrowData.generatedPaylink
    if (!link) return

    // Use Web Share API if available
    if (navigator.share) {
      try {
        await navigator.share({
          title: "Claim your payment",
          text: "Click this link to claim your payment on Obsidion",
          url: link,
        })
        console.log("Paylink shared successfully")
      } catch (err) {
        console.error("Error sharing paylink:", err)
        // Fall back to copying to clipboard
        copyToClipboard(link, setCopiedPaylink)
      }
    } else {
      // Fall back to copying to clipboard
      copyToClipboard(link, setCopiedPaylink)
    }
  }

  // Memoize email lookup status conversion
  const emailLookupStatus = useMemo(() => {
    if (selectedContact && selectedContact.address && selectedContact.address.trim() !== "") {
      return {
        success: true,
        message: `Using address from contacts: ${selectedContact.address.slice(
          0,
          6,
        )}...${selectedContact.address.slice(-4)}`,
        address: selectedContact.address,
      }
    }

    if (autoLookupResult) {
      return {
        success: autoLookupResult.success,
        message: autoLookupResult.message,
        address: autoLookupResult.address,
      }
    }

    return null
  }, [selectedContact, autoLookupResult])

  const handleFaucet = async (tokenType: string) => {
    if (!faucetService) return
    setIsFaucetLoading(true)
    try {
      // Request tokens from the faucet
      const token = await faucetService.getFaucet(tokenType)
      if (!token) return
      await loadAssets({
        skipLocal: true,
        tokensToUpdateBalance: [token],
        onlyPrivateOrPublic: "private",
      })
      setIsFaucetModalOpen(false)
    } catch (error) {
      console.error("Faucet error:", error)
      setError(error instanceof Error ? error.message : "Failed to get faucet tokens")
    } finally {
      setIsFaucetLoading(false)
    }
  }

  // Function to send paylink via email
  const sendEmail = async (email: string, paylink: string, txHash: string) => {
    try {
      setEmailSending(true)
      setEmailError(null)
      if (!pxe) return
      const networkId = (await (await pxe.getBlock(1))?.hash())?.toString() || ""

      const result = await sendPaylinkEmail(email, paylink, txHash, networkId)

      if (!result) {
        throw new Error("Failed to send email")
      }

      setEmailSent(true)
    } catch (error) {
      console.error("Failed to send paylink email:", error)
      setEmailError("Failed to send email notification")
    } finally {
      setEmailSending(false)
    }
  }

  return (
    <div className="w-full h-[50vh]">
      {error && (
        <div className="mb-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200 flex items-center gap-2 animate-fadeIn">
          <AlertCircle className="h-5 w-5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {success ? (
        <div className="space-y-6 animate-fadeIn">
          <div className="flex justify-center">
            <div className="w-16 h-16 rounded-full bg-green-50 dark:bg-green-900/20 flex items-center justify-center animate-scaleIn">
              <CheckCircle className="h-8 w-8 text-green-500 dark:text-green-400" />
            </div>
          </div>

          {/* Only show payment link if we used the escrow flow */}
          {escrowData.escrowSecret && (
            <div className="bg-purple-50 dark:bg-blue-900/30 rounded-lg p-5 border border-purple-200 dark:border-blue-800 transition-all duration-200 hover:shadow-md">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-medium text-gray-800 dark:text-gray-200 flex items-center">
                  <Share2 className="h-5 w-5 mr-2 text-purple-500 dark:text-blue-400" />
                  Payment Link
                </h3>

                <button
                  onClick={() =>
                    escrowData.generatedPaylink &&
                    copyToClipboard(escrowData.generatedPaylink, setCopiedPaylink)
                  }
                  className="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 rounded-full hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                  title="Copy to clipboard"
                >
                  {copiedPaylink ? (
                    <CheckCircle className="h-5 w-5 text-green-500 dark:text-green-400" />
                  ) : (
                    <Copy className="h-5 w-5" />
                  )}
                </button>
              </div>

              {/* Email sending status */}
              <div className="mb-4">
                {emailSending && (
                  <div className="flex items-center gap-2 text-sm text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/20 p-3 rounded-md">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <Mail className="h-4 w-4" />
                    Sending email to {paymentData.email}...
                  </div>
                )}

                {emailSent && !emailSending && (
                  <div className="flex items-center gap-2 text-sm text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-900/20 p-3 rounded-md">
                    <CheckCircle className="h-4 w-4" />
                    <Mail className="h-4 w-4" />
                    Email sent successfully to {paymentData.email}!
                  </div>
                )}

                {emailError && !emailSending && (
                  <div className="flex items-center gap-2 text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 p-3 rounded-md">
                    <AlertCircle className="h-4 w-4" />
                    <Mail className="h-4 w-4" />
                    {emailError}
                  </div>
                )}
              </div>

              {escrowData.generatedPaylink ? (
                <>
                  <div className="bg-white dark:bg-gray-700 p-3 rounded-md border border-gray-200 dark:border-gray-600 mb-4">
                    <p className="font-mono text-xs text-gray-800 dark:text-gray-200 break-all">
                      {escrowData.generatedPaylink}
                    </p>
                  </div>

                  <div className="flex space-x-2">
                    <button
                      onClick={handleSharePaylink}
                      className="flex-1 py-2 px-4 bg-purple-600 dark:bg-blue-600 text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors flex items-center justify-center gap-2"
                    >
                      <Share2 className="h-4 w-4" />
                      Share Link
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          )}

          <div className="bg-gray-50 dark:bg-gray-700 rounded-md p-4 text-sm">
            <h4 className="font-medium text-gray-800 dark:text-gray-200 mb-2 flex items-center gap-2">
              <Coins className="h-4 w-4 text-purple-500 dark:text-blue-400" />
              Payment Details
            </h4>
            <div className="space-y-2 text-gray-600 dark:text-gray-400">
              <p className="flex items-center gap-2">
                <Mail className="h-4 w-4 text-purple-500 dark:text-blue-400" />
                <span>
                  Recipient: <span className="font-medium">{paymentData.email}</span>
                </span>
              </p>
              <p className="flex items-center gap-2">
                <Coins className="h-4 w-4 text-purple-500 dark:text-blue-400" />
                <span>
                  Amount:{" "}
                  <span className="font-medium">
                    {paymentData.amount} {selectedAsset?.symbol || "WETH"}
                  </span>
                </span>
              </p>
              <p className="flex items-center gap-2">
                <span className="w-4 h-4 flex items-center justify-center text-purple-500 dark:text-blue-400">
                  $
                </span>
                <span>
                  Value: <span className="font-medium">${dollarValue}</span>
                </span>
              </p>
            </div>
          </div>

          <button
            onClick={resetState}
            className="w-full py-2 px-4 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 rounded-md hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors flex items-center justify-center gap-2"
          >
            <SendIcon className="h-4 w-4" />
            Send Another Payment
          </button>
        </div>
      ) : (
        <div className="space-y-4 animate-fadeIn">
          <div className="flex flex-col gap-2">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300 flex items-center gap-2">
              <Mail className="h-4 w-4 text-purple-500 dark:text-blue-400" />
              Recipient Email
            </label>
            <div className="relative">
              <input
                type="email"
                ref={emailInputRef}
                value={paymentData.email}
                onChange={(e) => setPaymentData((prev) => ({ ...prev, email: e.target.value }))}
                placeholder="recipient@example.com"
                disabled={loading || isProcessing}
                className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500 transition-all duration-200"
                onKeyDown={handleEmailKeyDown}
              />

              {/* Email suggestions dropdown */}
              {showSuggestions && emailSuggestions.length > 0 && (
                <div className="absolute z-10 w-full mt-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded-md shadow-lg max-h-60 overflow-y-auto">
                  {emailSuggestions.map((suggestion, index) => (
                    <div
                      key={`${suggestion.email}-${index}`}
                      className={cn(
                        "px-3 py-2 cursor-pointer flex items-center justify-between hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors",
                        selectedSuggestionIndex === index && "bg-purple-50 dark:bg-blue-900/30",
                      )}
                      onMouseDown={() => selectSuggestion(suggestion)}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <Mail className="w-4 h-4 text-purple-500 dark:text-blue-400 flex-shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                            {suggestion.email}
                          </div>
                          <div className="text-xs text-gray-500 dark:text-gray-400 truncate">
                            {suggestion.name}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Email registry status and automatic checking */}
            {isEmailRecipient && (
              <div className="flex items-center justify-between mt-1">
                {isCheckingEmail ? (
                  <div className="text-xs text-gray-500 dark:text-gray-400 flex items-center">
                    <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                    Checking email registry...
                  </div>
                ) : null}
                {isValidatingContact ? (
                  <div className="text-xs text-gray-500 dark:text-gray-400 flex items-center">
                    <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                    Validating contact address...
                  </div>
                ) : null}
              </div>
            )}

            {emailLookupStatus && (
              <div
                className={`text-xs rounded p-2 flex items-center gap-2 transition-all duration-200 ${
                  emailLookupStatus.success
                    ? "bg-green-50 dark:bg-green-900/20 text-green-600 dark:text-green-400"
                    : "bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400"
                }`}
              >
                {emailLookupStatus.success ? (
                  <CheckCircle className="w-3 h-3" />
                ) : (
                  <AlertCircle className="w-3 h-3" />
                )}
                {emailLookupStatus.success
                  ? emailLookupStatus.message
                  : "Email not found in registry, will generate paylink"}
              </div>
            )}

            {/* Address update notification */}
            {addressUpdatedInfo && emailLookupStatus?.success && (
              <div className="mt-1 text-xs text-gray-600 dark:text-gray-400 pl-2">
                Address updated: {addressUpdatedInfo.oldAddress.slice(0, 6)}...
                {addressUpdatedInfo.oldAddress.slice(-4)} →{" "}
                {addressUpdatedInfo.newAddress.slice(0, 6)}...
                {addressUpdatedInfo.newAddress.slice(-4)}
              </div>
            )}

            {/* Show message when selected contact has no address */}
            {selectedContact &&
              selectedContact.email &&
              (!selectedContact.address ||
                selectedContact.address === "" ||
                selectedContact.address === "...") && (
                <div className="text-xs rounded p-2 flex items-center gap-2 transition-all duration-200 bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400">
                  <AlertCircle className="w-3 h-3" />
                  <span>Email not found in registry, will generate paylink</span>
                </div>
              )}
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium text-gray-700 dark:text-gray-300 flex items-center gap-2">
                <Coins className="h-4 w-4 text-purple-500 dark:text-blue-400" />
                Asset
              </label>
              <span className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-1">
                <Shield className="w-3 h-3 text-purple-500 dark:text-blue-400" />
                Private Payments Only
              </span>
            </div>
            {selectedAsset && assets && assets.length > 0 ? (
              <AssetDropdown
                selectedAsset={selectedAsset}
                assets={assets}
                onAssetSelect={setSelectedAsset}
                onGetAssets={() => setIsFaucetModalOpen(true)}
                showPrivateBalanceOnly={true}
              />
            ) : (
              <div className="flex items-center justify-between p-2 text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800 rounded-md">
                <div className="flex items-center gap-2">
                  <Coins className="h-4 w-4" />
                  <span>No assets available</span>
                </div>
                <button
                  onClick={() => setIsFaucetModalOpen(true)}
                  disabled={!faucetService || isFaucetLoading}
                  className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-purple-600 dark:text-blue-400 bg-purple-50 dark:bg-blue-900/30 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isFaucetLoading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Getting Assets...
                    </>
                  ) : (
                    <>
                      <GlassWater className="h-4 w-4" />
                      Get Assets
                    </>
                  )}
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300 flex items-center gap-2">
              <span className="w-4 h-4 flex items-center justify-center text-purple-500 dark:text-blue-400">
                $
              </span>
              Amount
            </label>
            <div className="space-y-1">
              <input
                type="text"
                placeholder="0.00"
                value={paymentData.amount}
                onChange={handleAmountChange}
                disabled={loading || isProcessing}
                className={`w-full p-2 border rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 transition-all duration-200 ${
                  amountError
                    ? "border-red-500 dark:border-red-500 focus:ring-red-500 focus:border-red-500 dark:focus:ring-red-500 dark:focus:border-red-500"
                    : "border-gray-300 dark:border-gray-600 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500"
                }`}
              />
              {paymentData.amount && !amountError && (
                <p className="text-xs text-gray-500 dark:text-gray-400 pl-1 flex items-center gap-1">
                  <span className="w-3 h-3 flex items-center justify-center text-purple-500 dark:text-blue-400">
                    $
                  </span>
                  ≈ ${dollarValue}
                </p>
              )}
              {amountError && (
                <p className="text-xs text-red-500 dark:text-red-400 pl-1">{amountError}</p>
              )}
            </div>
          </div>

          <button
            onClick={handleSend}
            disabled={
              loading ||
              isProcessing ||
              !paymentData.email ||
              !paymentData.amount ||
              !!amountError ||
              !selectedAsset ||
              isCheckingEmail ||
              !payToEmailService
            }
            className={cn(
              "w-full mt-4 px-4 py-3 flex items-center justify-center rounded-md transition-all duration-200",
              loading ||
                isProcessing ||
                !paymentData.email ||
                !paymentData.amount ||
                !!amountError ||
                !selectedAsset ||
                isCheckingEmail ||
                !payToEmailService
                ? "bg-gray-300 dark:bg-gray-700 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                : "bg-purple-600 dark:bg-blue-600 text-white hover:bg-purple-700 dark:hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 dark:focus:ring-offset-gray-900 transform hover:scale-[1.02]",
            )}
          >
            {loading || isProcessing ? (
              <div className="flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                Sending...
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <SendIcon className="h-4 w-4" />
                Send Payment
              </div>
            )}
          </button>
        </div>
      )}

      <FaucetModal
        opened={isFaucetModalOpen}
        onClose={() => setIsFaucetModalOpen(false)}
        onFaucet={handleFaucet}
      />
    </div>
  )
}
