import { useState, useEffect, useRef } from "react"
import {
  SendIcon,
  Loader2,
  Copy,
  Share2,
  CheckCircle,
  AlertCircle,
} from "lucide-react"
import { useAccountContext, useAssetContext, useNetworkContext } from "src/contexts"
import cn from "classnames"
import { AssetDropdown } from "../AssetDropdown"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { TransactionService } from "src/backend/services"
import { useEmail, usePayToEmail, useServiceStatus } from "src/hooks"
import { lookupEmailAddress, EMAIL_REGEX } from "src/utils/emailUtils"
import { getPaymentOptions } from "src/utils"
import { PayToEmailCreateTransactionResult } from "@obsidion/kernel"

export function PayToEmail() {
  const [email, setEmail] = useState("")
  const [amount, setAmount] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const { kernelAccount } = useAccountContext()
  const { assets, loadAssets } = useAssetContext()
  const { pxe } = useNetworkContext()
  const [selectedAsset, setSelectedAsset] = useState(assets?.[0] || null)
  const [escrowSecret, setEscrowSecret] = useState<string | null>(null)
  const [kernelAccountAddress, setKernelAccountAddress] = useState<string | null>(null)
  const [copiedSecret, setCopiedSecret] = useState(false)
  const [copiedAddress, setCopiedAddress] = useState(false)
  const [partialAddress, setPartialAddress] = useState("")
  const [copiedPartialAddress, setCopiedPartialAddress] = useState(false)
  const [copiedPaylink, setCopiedPaylink] = useState(false)
  const [generatedPaylink, setGeneratedPaylink] = useState<string | null>(null)
  const [queueId, setQueueId] = useState<string | null>(null)

  // Add emailRegistry service
  const { emailRegistryService } = useEmail()
  const { payToEmailService } = usePayToEmail()
  const [emailLookupStatus, setEmailLookupStatus] = useState<{
    success: boolean
    message: string
    address?: string
  } | null>(null)
  const [isCheckingEmail, setIsCheckingEmail] = useState(false)

  // Add a ref to track if we've attempted to load assets
  const hasAttemptedLoad = useRef(false)

  // Connect to service status if queueId exists
  useServiceStatus(payToEmailService, queueId);

  // Add effect to update selectedAsset when assets are loaded
  useEffect(() => {
    if ((!assets || assets.length === 0) && loadAssets && !hasAttemptedLoad.current) {
      // Mark that we've attempted to load assets to prevent infinite loops
      hasAttemptedLoad.current = true

      // If assets are empty or null, try to load them
      console.log("PayToEmail: Assets not found, attempting to load assets")
      loadAssets()
    } else if (assets && assets.length > 0 && !selectedAsset) {
      setSelectedAsset(assets[0])
      console.log("Setting initial selectedAsset:", assets[0].symbol)
    }
  }, [assets, selectedAsset, loadAssets])

  // Load stored paylink data on component mount
  useEffect(() => {
    const storedPaymentData = localStorage.getItem("obsidion_email_payment_data")
    if (storedPaymentData) {
      try {
        const parsedData = JSON.parse(storedPaymentData)
        setEscrowSecret(parsedData.escrowSecret || null)
        setKernelAccountAddress(parsedData.kernelAccountAddress || null)
        setPartialAddress(parsedData.partialAddress || "")
        setGeneratedPaylink(parsedData.generatedPaylink || null)
        setSuccess(true)
      } catch (e) {
        console.error("Failed to parse stored payment data:", e)
        // Clear invalid data
        localStorage.removeItem("obsidion_email_payment_data")
      }
    }
  }, [])

  // instead just clear the status when email changes
  useEffect(() => {
    if (EMAIL_REGEX.test(email)) {
      setEmailLookupStatus(null)
    }
  }, [email])

  const handleCheckEmail = async (force = false) => {
    if (!EMAIL_REGEX.test(email) || (isCheckingEmail && !force) || !kernelAccount) {
      return
    }

    setIsCheckingEmail(true)
    setEmailLookupStatus(null)

    try {
      const result = await lookupEmailAddress(email, emailRegistryService, pxe, kernelAccount)

      setEmailLookupStatus(result)
    } finally {
      setIsCheckingEmail(false)
    }
  }

  const handleSend = async () => {
    if (!email) {
      setError("Please enter an email address")
      return
    }

    if (!amount || isNaN(parseFloat(amount)) || parseFloat(amount) <= 0) {
      setError("Please enter a valid amount")
      return
    }

    if (!selectedAsset) {
      setError("Please select an asset to send")
      return
    }

    if (!payToEmailService) {
      setError("Payment service not initialized")
      return
    }

    if (!pxe) {
      setError("PXE not initialized")
      return
    }

    setLoading(true)
    setError(null)

    try {
      // Get transaction queue service
      const queueService = TransactionQueueService.getInstance()

      // Create transaction queue item - estimated 30s for full process
      const newQueueId = queueService.addToQueue(
        `Send ${amount} ${selectedAsset.symbol} to ${email}`, 
        30000
      )
      setQueueId(newQueueId)
            
      // Get payment options
      const paymentOptions = await getPaymentOptions(pxe)

      // Check if email is registered and we should send directly
      if (emailLookupStatus?.success && emailLookupStatus.address) {
        // Direct transfer to the registered address using the service
        const result = await payToEmailService.sendDirectToAddress(
          emailLookupStatus.address, 
          amount, 
          selectedAsset,
          email,
          paymentOptions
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
      } else {
        // Use the escrow process for unregistered emails via the service
        const result = await payToEmailService.createPayToEmail(
          email, 
          amount, 
          selectedAsset,
          paymentOptions
        )
        
        // Get the initial result data
        const { escrowSecret, senderAddress, partialAddress, email: resultEmail } = result
        const txHash = (await result.txHash).toString()
        
        // Generate and store the payment link
        const paylink = payToEmailService.generatePaymentLink(
          escrowSecret,
          senderAddress,
          partialAddress
        )
        setGeneratedPaylink(paylink)

        // Store escrow details for UI display
        setEscrowSecret(escrowSecret)
        setKernelAccountAddress(senderAddress)
        setPartialAddress(partialAddress)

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
          paylink
        )

        // mark as being mined
        queueService.updateStatus(newQueueId, "mining", 80, undefined, txHash)

        // Wait for the transaction to complete
        await result.txPromise

        // Update status to completed
        queueService.updateStatus(newQueueId, "success", 100, undefined, txHash)

        // Update transaction with completion information
        TransactionService.updateTransactionCompletion(newQueueId, "success", Date.now())

        // Set the success state
        setSuccess(true)

        // Store the payment data when successful
        const paymentData = {
          escrowSecret,
          kernelAccountAddress: senderAddress,
          partialAddress,
          generatedPaylink: paylink,
          timestamp: Date.now(),
        }
        localStorage.setItem("obsidion_email_payment_data", JSON.stringify(paymentData))
      }
    } catch (err) {
      console.error("Failed to send payment:", err)
      setError("Failed to send payment. Please try again.")
      setEscrowSecret(null)
      setKernelAccountAddress(null)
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
      setAmount(value)
    }
  }

  const amountValue = parseFloat(amount) || 0
  const dollarValue = selectedAsset ? (amountValue * (selectedAsset.price || 0)).toFixed(2) : "0.00"

  const handleSharePaylink = async () => {
    const link = generatedPaylink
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

  // Add function to clear stored payment data
  const clearStoredPaymentData = () => {
    localStorage.removeItem("obsidion_email_payment_data")
    setSuccess(false)
    setEscrowSecret(null)
    setKernelAccountAddress(null)
    setPartialAddress("")
    setGeneratedPaylink(null)
    setEmail("")
    setAmount("")
  }

  return (
    <div className="w-full max-w-md mx-auto">
      <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-sm overflow-hidden">
        {/* Header */}
        <div className="p-6 border-b border-gray-200 dark:border-gray-700">
          <h2 className="text-xl font-bold text-gray-800 dark:text-gray-200 text-center">
            {success ? "Payment Sent" : "Pay to Email"}
          </h2>
          <p className="mt-1 text-center text-gray-600 dark:text-gray-400">
            {success
              ? "Your payment has been sent successfully"
              : "Send assets to someone using their email address"}
          </p>
        </div>

        {/* Content */}
        <div className="p-6">
          {error && (
            <div className="mb-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
              {error}
            </div>
          )}

          {success ? (
            <div className="space-y-6">
              <div className="flex justify-center">
                <div className="w-16 h-16 rounded-full bg-green-50 dark:bg-green-900/20 flex items-center justify-center">
                  <CheckCircle className="h-8 w-8 text-green-500 dark:text-green-400" />
                </div>
              </div>

              {/* Only show payment link if we used the escrow flow */}
              {escrowSecret && (
                <div className="bg-purple-50 dark:bg-blue-900/30 rounded-lg p-5 border border-purple-200 dark:border-blue-800">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-medium text-gray-800 dark:text-gray-200 flex items-center">
                      <Share2 className="h-5 w-5 mr-2 text-purple-500 dark:text-blue-400" />
                      Payment Link
                    </h3>

                    <button
                      onClick={() =>
                        generatedPaylink && copyToClipboard(generatedPaylink, setCopiedPaylink)
                      }
                      className="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 rounded-full hover:bg-gray-100 dark:hover:bg-gray-700"
                      title="Copy to clipboard"
                    >
                      {copiedPaylink ? (
                        <CheckCircle className="h-5 w-5 text-green-500 dark:text-green-400" />
                      ) : (
                        <Copy className="h-5 w-5" />
                      )}
                    </button>
                  </div>

                  {generatedPaylink ? (
                    <>
                      <div className="bg-white dark:bg-gray-700 p-3 rounded-md border border-gray-200 dark:border-gray-600 mb-4">
                        <p className="font-mono text-xs text-gray-800 dark:text-gray-200 break-all">
                          {generatedPaylink}
                        </p>
                      </div>

                      <div className="flex space-x-2">
                        <button
                          onClick={handleSharePaylink}
                          className="flex-1 py-2 px-4 bg-purple-600 dark:bg-blue-600 text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors flex items-center justify-center"
                        >
                          <Share2 className="h-4 w-4 mr-2" />
                          Share Link
                        </button>
                      </div>
                    </>
                  ) : null}
                </div>
              )}

              <div className="bg-gray-50 dark:bg-gray-700 rounded-md p-4 text-sm">
                <h4 className="font-medium text-gray-800 dark:text-gray-200 mb-2">
                  Payment Details
                </h4>
                <div className="space-y-1 text-gray-600 dark:text-gray-400">
                  <p>
                    Recipient: <span className="font-medium">{email}</span>
                  </p>
                  <p>
                    Amount:{" "}
                    <span className="font-medium">
                      {amount} {selectedAsset?.symbol || "ETH"}
                    </span>
                  </p>
                  <p>
                    Value: <span className="font-medium">${dollarValue}</span>
                  </p>
                </div>
              </div>

              <button
                onClick={clearStoredPaymentData}
                className="w-full py-2 px-4 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 rounded-md hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
              >
                Send Another Payment
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-col gap-2">
                <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                  Recipient Email
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="recipient@example.com"
                  disabled={loading}
                  className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500"
                />

                {/* Email registry status and check button */}
                {EMAIL_REGEX.test(email) && (
                  <div className="flex items-center justify-between mt-1">
                    {isCheckingEmail ? (
                      <div className="text-xs text-gray-500 dark:text-gray-400 flex items-center">
                        <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                        Checking email registry...
                      </div>
                    ) : (
                      <button
                        onClick={() => handleCheckEmail(true)}
                        disabled={loading}
                        className="w-full text-sm py-1 px-3 mt-1 bg-purple-100 dark:bg-blue-900 text-purple-700 dark:text-blue-300 rounded hover:bg-purple-200 dark:hover:bg-blue-800 transition-colors"
                      >
                        Check Email Registry
                      </button>
                    )}
                  </div>
                )}

                {emailLookupStatus && (
                  <div
                    className={`text-xs rounded p-2 ${
                      emailLookupStatus.success
                        ? "bg-green-50 dark:bg-green-900/20 text-green-600 dark:text-green-400"
                        : "bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400"
                    }`}
                  >
                    <div className="flex items-center">
                      {emailLookupStatus.success ? (
                        <CheckCircle className="w-3 h-3 mr-1" />
                      ) : (
                        <AlertCircle className="w-3 h-3 mr-1" />
                      )}
                      {emailLookupStatus.message}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                  Asset
                </label>
                {selectedAsset && assets ? (
                  <AssetDropdown
                    selectedAsset={selectedAsset}
                    assets={assets}
                    onAssetSelect={setSelectedAsset}
                  />
                ) : (
                  <div className="p-2 text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800 rounded-md">
                    No assets available
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                  Amount
                </label>
                <div className="space-y-1">
                  <input
                    type="text"
                    placeholder="0.00"
                    value={amount}
                    onChange={handleAmountChange}
                    disabled={loading}
                    className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500"
                  />
                  {amount && (
                    <p className="text-xs text-gray-500 dark:text-gray-400 pl-1">
                      ≈ ${dollarValue}
                    </p>
                  )}
                </div>
              </div>

              <button
                onClick={handleSend}
                disabled={loading || !email || !amount || !selectedAsset || isCheckingEmail || !payToEmailService}
                className={cn(
                  "w-full mt-4 px-4 py-3 flex items-center justify-center rounded-md transition-colors",
                  loading || !email || !amount || !selectedAsset || isCheckingEmail || !payToEmailService
                    ? "bg-gray-300 dark:bg-gray-700 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                    : "bg-purple-600 dark:bg-blue-600 text-white hover:bg-purple-700 dark:hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 dark:focus:ring-offset-gray-900",
                )}
              >
                {loading ? (
                  <div className="flex items-center">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Sending...
                  </div>
                ) : (
                  <div className="flex items-center">
                    <SendIcon className="mr-2 h-4 w-4" />
                    Send Payment
                  </div>
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
