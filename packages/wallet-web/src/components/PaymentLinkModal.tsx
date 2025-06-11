import { useState, useEffect } from "react"
import {
  XIcon,
  Copy,
  Share2,
  CheckCircle,
  Mail,
  Coins,
  SendIcon,
  Loader2,
  AlertCircle,
} from "lucide-react"
import { PaymentLinkData } from "../contexts/PaymentLinkContext"
import { usePayToEmail } from "../hooks"

interface PaymentLinkModalProps {
  paymentLinkData: PaymentLinkData
  onClose: () => void
}

export function PaymentLinkModal({ paymentLinkData, onClose }: PaymentLinkModalProps) {
  const [copiedPaylink, setCopiedPaylink] = useState(false)
  const [emailSending, setEmailSending] = useState(false)
  const [emailSent, setEmailSent] = useState(false)
  const [emailError, setEmailError] = useState<string | null>(null)
  const { paymentLink, email, amount, symbol, price } = paymentLinkData
  const { sendPaylinkEmail } = usePayToEmail()

  // Close modal on escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose()
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [onClose])

  // Send email automatically when modal opens (only once)
  useEffect(() => {
    const sendEmail = async () => {
      try {
        setEmailSending(true)
        setEmailError(null)

        const result = await sendPaylinkEmail(email, paymentLink)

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

    sendEmail()
    // Only run once when component mounts - no dependencies to avoid loops
  }, [])

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedPaylink(true)
      setTimeout(() => setCopiedPaylink(false), 2000)
    } catch (err) {
      console.error("Failed to copy text: ", err)
    }
  }

  const handleSharePaylink = async () => {
    // Use Web Share API if available
    if (navigator.share) {
      try {
        await navigator.share({
          title: "Claim your payment",
          text: "Click this link to claim your payment on Obsidion",
          url: paymentLink,
        })
        console.log("Paylink shared successfully")
      } catch (err) {
        console.error("Error sharing paylink:", err)
        // Fall back to copying to clipboard
        copyToClipboard(paymentLink)
      }
    } else {
      // Fall back to copying to clipboard
      copyToClipboard(paymentLink)
    }
  }

  // Calculate dollar value
  const dollarValue = (parseFloat(amount) * price).toFixed(2)

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center transition-opacity animate-fadeIn"
        onClick={onClose}
      >
        {/* Modal */}
        <div
          className="bg-white dark:bg-gray-800 rounded-xl shadow-xl max-w-md w-[90%] mx-auto p-6 relative animate-scaleIn"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Close button */}
          <button
            onClick={onClose}
            className="absolute top-4 right-4 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
            aria-label="Close"
          >
            <XIcon className="w-5 h-5" />
          </button>

          {/* Success icon */}
          <div className="flex justify-center mb-6">
            <div className="w-16 h-16 rounded-full bg-green-50 dark:bg-green-900/20 flex items-center justify-center animate-scaleIn">
              <CheckCircle className="h-8 w-8 text-green-500 dark:text-green-400" />
            </div>
          </div>

          <h2 className="text-xl font-semibold text-center text-gray-900 dark:text-gray-100 mb-2">
            Payment Link Generated
          </h2>

          <p className="text-center text-gray-600 dark:text-gray-400 mb-6">
            Send this link to {email} so they can claim their payment.
          </p>

          {/* Email sending status */}
          <div className="mb-4">
            {emailSending && (
              <div className="flex items-center gap-2 text-sm text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/20 p-3 rounded-md">
                <Loader2 className="h-4 w-4 animate-spin" />
                <Mail className="h-4 w-4" />
                Sending email to {email}...
              </div>
            )}

            {emailSent && !emailSending && (
              <div className="flex items-center gap-2 text-sm text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-900/20 p-3 rounded-md">
                <CheckCircle className="h-4 w-4" />
                <Mail className="h-4 w-4" />
                Email sent successfully to {email}!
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

          {/* Payment link card */}
          <div className="bg-purple-50 dark:bg-blue-900/30 rounded-lg p-5 border border-purple-200 dark:border-blue-800 transition-all duration-200 hover:shadow-md mb-4">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-medium text-gray-800 dark:text-gray-200 flex items-center">
                <Share2 className="h-5 w-5 mr-2 text-purple-500 dark:text-blue-400" />
                Payment Link
              </h3>

              <button
                onClick={() => copyToClipboard(paymentLink)}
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

            <div className="bg-white dark:bg-gray-700 p-3 rounded-md border border-gray-200 dark:border-gray-600 mb-4">
              <p className="font-mono text-xs text-gray-800 dark:text-gray-200 break-all">
                {paymentLink}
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
          </div>

          {/* Payment details */}
          <div className="bg-gray-50 dark:bg-gray-700 rounded-md p-4 text-sm mb-4">
            <h4 className="font-medium text-gray-800 dark:text-gray-200 mb-2 flex items-center gap-2">
              <Coins className="h-4 w-4 text-purple-500 dark:text-blue-400" />
              Payment Details
            </h4>
            <div className="space-y-2 text-gray-600 dark:text-gray-400">
              <p className="flex items-center gap-2">
                <Mail className="h-4 w-4 text-purple-500 dark:text-blue-400" />
                <span>
                  Recipient: <span className="font-medium">{email}</span>
                </span>
              </p>
              <p className="flex items-center gap-2">
                <Coins className="h-4 w-4 text-purple-500 dark:text-blue-400" />
                <span>
                  Amount:{" "}
                  <span className="font-medium">
                    {amount} {symbol}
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

          {/* Done button */}
          <button
            onClick={onClose}
            className="w-full py-2 px-4 bg-purple-600 dark:bg-blue-600 text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors flex items-center justify-center gap-2"
          >
            <CheckCircle className="h-4 w-4" />
            Done
          </button>
        </div>
      </div>
    </>
  )
}
