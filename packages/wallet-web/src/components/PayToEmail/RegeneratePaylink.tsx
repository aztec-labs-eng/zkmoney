import { useState, useEffect } from "react"
import { Copy, CheckCheck, Share2, X, Loader2 } from "lucide-react"
import cn from "classnames"
import { EmailPaymentTransaction } from "src/types"
import { AccountStorage } from "src/backend"

interface RegeneratePaymentProps {
  transaction: EmailPaymentTransaction
  onClose: () => void
}

export function RegeneratePaylink({ transaction, onClose }: RegeneratePaymentProps) {
  const [copiedPaylink, setCopiedPaylink] = useState(false)
  const [generatedPaylink, setGeneratedPaylink] = useState<string | null>(
    transaction.paylink || null,
  )
  const [isGenerating, setIsGenerating] = useState(!transaction.paylink)

  // Generate payment link from transaction data
  const generatePaylink = () => {
    if (
      !transaction.escrowSecret ||
      !transaction.obsidionAccountAddress ||
      !transaction.partialAddress
    ) {
      console.error("Cannot generate paylink: missing required information in transaction")
      return null
    }

    // Create base URL with origin only
    const baseUrl = window.location.origin

    // Create URL parameters
    const params = new URLSearchParams()
    params.append("secret", transaction.escrowSecret)
    params.append("sender", transaction.obsidionAccountAddress)
    params.append("partial", transaction.partialAddress)
    const queryString = params.toString()

    // Generate the payment link URL
    const paylink = `${baseUrl}/email_payments?${queryString}` // Hash routing

    console.log("[RegeneratePaylink] Generated payment link:", paylink)

    // Save the paylink to the transaction record
    try {
      const currentAccount = AccountStorage.getCurrentAccount()
      if (currentAccount) {
        // Find the transaction by its unique identifiers
        const txIndex = currentAccount.transactions.findIndex(
          (tx) =>
            tx.txHash === transaction.txHash &&
            "emailPaymentAction" in tx &&
            tx.emailPaymentAction === transaction.emailPaymentAction &&
            "escrowSecret" in tx &&
            tx.escrowSecret === transaction.escrowSecret,
        )

        if (txIndex >= 0) {
          // Type assertion to let TypeScript know this is an EmailPaymentTransaction
          const emailTx = currentAccount.transactions[txIndex] as EmailPaymentTransaction
          emailTx.paylink = paylink
          AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
          console.log("[RegeneratePaylink] Updated transaction record with new payment link")
        }
      }
    } catch (error) {
      console.error("[RegeneratePaylink] Error updating transaction record:", error)
    }

    setGeneratedPaylink(paylink)
    setIsGenerating(false)
    return paylink
  }

  // Automatically generate link when component mounts
  useEffect(() => {
    if (
      !generatedPaylink &&
      transaction.escrowSecret &&
      transaction.obsidionAccountAddress &&
      transaction.partialAddress
    ) {
      setIsGenerating(true)
      // Add a small delay to show loading state
      const timer = setTimeout(() => {
        generatePaylink()
      }, 300)
      return () => clearTimeout(timer)
    }
  }, [])

  // Add keyboard event handler to close with Escape key
  useEffect(() => {
    const handleEscapeKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose()
      }
    }

    window.addEventListener("keydown", handleEscapeKey)
    return () => {
      window.removeEventListener("keydown", handleEscapeKey)
    }
  }, [onClose])

  const copyToClipboard = async (text: string, setIsCopied: (copied: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(text)
      setIsCopied(true)
      setTimeout(() => setIsCopied(false), 2000)
    } catch (err) {
      console.error("Failed to copy text: ", err)
    }
  }

  const handleSharePaylink = async () => {
    const link = generatedPaylink || generatePaylink()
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
        // Close the modal after successful share
        setTimeout(() => onClose(), 500)
      } catch (err) {
        console.error("Error sharing paylink:", err)
        // Fall back to copying to clipboard
        copyToClipboard(link, setCopiedPaylink)
      }
    } else {
      // Fall back to copying to clipboard
      copyToClipboard(link, setCopiedPaylink)
      // Close the modal after copying is done
      setTimeout(() => onClose(), 1000)
    }
  }

  const handleCopyAndClose = async (text: string) => {
    await copyToClipboard(text, setCopiedPaylink)
    // Close the modal after a brief delay to allow the user to see the copy confirmation
    setTimeout(() => onClose(), 500)
  }

  // Check if transaction has all required data for regenerating a link
  const canRegenerateLink = !!(
    transaction.escrowSecret &&
    transaction.obsidionAccountAddress &&
    transaction.partialAddress
  )

  return (
    <div className="fixed inset-0 bg-black/50 dark:bg-black/70 flex items-center justify-center z-50">
      <div className="bg-white dark:bg-gray-900 rounded-lg p-5 m-4 max-w-md w-full shadow-xl">
        <div className="flex justify-between items-center mb-4">
          <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-200">
            Email Payment Link
          </h3>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {canRegenerateLink ? (
          <div className="space-y-4">
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {isGenerating
                ? "Generating payment link..."
                : "Here's the payment link for this email payment. The recipient can use this link to claim their funds."}
            </p>

            {isGenerating ? (
              <div className="flex justify-center py-8">
                <Loader2 className="h-8 w-8 animate-spin text-purple-600 dark:text-blue-400" />
              </div>
            ) : generatedPaylink ? (
              <div className="space-y-4">
                <div className="flex flex-col space-y-2">
                  <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    Payment Link:
                  </label>
                  <div className="flex items-center">
                    <div className="bg-white dark:bg-gray-400 px-3 py-2 rounded border border-gray-300 dark:border-gray-600 flex-1 font-mono text-sm overflow-x-auto">
                      {generatedPaylink}
                    </div>
                    <button
                      onClick={() => handleCopyAndClose(generatedPaylink)}
                      className="ml-2 p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                    >
                      {copiedPaylink ? (
                        <CheckCheck className="h-5 w-5 text-green-500" />
                      ) : (
                        <Copy className="h-5 w-5" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  onClick={handleSharePaylink}
                  className="w-full mt-2 px-4 py-2 flex items-center justify-center bg-purple-100 dark:bg-blue-800 text-purple-700 dark:text-blue-100 rounded-md hover:bg-purple-200 dark:hover:bg-blue-700 transition-colors"
                >
                  <Share2 className="mr-2 h-4 w-4" />
                  Share Link
                </button>
              </div>
            ) : (
              <div className="text-center py-4">
                <p className="text-red-600 dark:text-red-400">
                  Error generating payment link. Please try again.
                </p>
              </div>
            )}
          </div>
        ) : (
          <div className="text-center py-4">
            <p className="text-red-600 dark:text-red-400">
              Cannot regenerate payment link for this transaction. Missing required information.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
