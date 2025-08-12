import { useState, useEffect } from "react"
import { useLocation } from "react-router-dom"
import { Mail, ArrowDownToLine } from "lucide-react"
import cn from "classnames"
import { PayToEmail } from "./emailPayment/PayToEmail"
import { ClaimFromEmail } from "./emailPayment/ClaimFromEmail"

export function EmailPayments() {
  const [activeTab, setActiveTab] = useState<"send" | "claim">("send")
  const location = useLocation()

  // Function to check if URL contains claim parameters
  const hasClaimParameters = (url: string) => {
    try {
      const urlObj = new URL(url)
      const searchParams = new URLSearchParams(urlObj.search)
      const hashParams = urlObj.hash
        ? new URLSearchParams(urlObj.hash.split("?")[1] || "")
        : new URLSearchParams()

      const hasSecret = searchParams.has("secret") || hashParams.has("secret")
      const hasSender = searchParams.has("sender") || hashParams.has("sender")
      const hasPartial = searchParams.has("partial") || hashParams.has("partial")

      return hasSecret && hasSender && hasPartial
    } catch (err) {
      console.error("Error parsing URL:", err)
      return false
    }
  }

  // Function to check clipboard content
  const checkClipboard = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim()
      if (text && text.startsWith(window.location.origin) && hasClaimParameters(text)) {
        console.log("Found claim link in clipboard, switching to claim tab")
        setActiveTab("claim")
      }
    } catch (err) {
      console.error("Failed to read clipboard:", err)
    }
  }

  // Check for claim parameters in URL and clipboard on mount
  useEffect(() => {
    // Check both regular query params and hash params
    const searchParams = new URLSearchParams(location.search)
    const hashParams = location.hash
      ? new URLSearchParams(location.hash.split("?")[1] || "")
      : new URLSearchParams()

    const hasSecret = searchParams.has("secret") || hashParams.has("secret")
    const hasSender = searchParams.has("sender") || hashParams.has("sender")
    const hasPartial = searchParams.has("partial") || hashParams.has("partial")
    const tabParam = searchParams.get("tab") || hashParams.get("tab")

    // If tab parameter is specified, switch to that tab
    if (tabParam === "claim") {
      console.log("[EmailPayments] Switching to claim tab due to tab parameter")
      setActiveTab("claim")
    }
    // If we detect claim parameters, switch to claim tab
    else if (hasSecret && hasSender && hasPartial) {
      console.log("[EmailPayments] Detected claim parameters in URL, switching to claim tab")
      setActiveTab("claim")
    }
    // If no URL parameters, check clipboard
    else {
      checkClipboard()
    }
  }, [location])

  return (
    <div className="min-h-[85vh] w-full max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      {/* Header Section */}
      <div className="text-center mb-8">
        <h1 className="text-3xl font-bold text-gray-900 dark:text-white mb-3">Pay to Email</h1>
        <p className="text-gray-600 dark:text-gray-400 max-w-2xl mx-auto">
          An email is all you need to pay and get paid
        </p>
      </div>

      {/* Main Container */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-lg overflow-hidden border border-gray-100 dark:border-gray-800">
        {/* Tabs */}
        <div className="flex border-b border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50">
          <button
            onClick={() => setActiveTab("send")}
            className={cn(
              "flex-1 py-5 text-center font-medium transition-all duration-200 relative group",
              activeTab === "send"
                ? "text-purple-600 dark:text-blue-400"
                : "text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300",
            )}
          >
            <div className="flex items-center justify-center gap-2">
              <Mail className="h-5 w-5" />
              <span>Pay</span>
            </div>
            {activeTab === "send" && (
              <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-purple-600 dark:bg-blue-400 transform origin-left transition-transform duration-200"></span>
            )}
          </button>
          <button
            onClick={() => setActiveTab("claim")}
            className={cn(
              "flex-1 py-5 text-center font-medium transition-all duration-200 relative group",
              activeTab === "claim"
                ? "text-purple-600 dark:text-blue-400"
                : "text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300",
            )}
          >
            <div className="flex items-center justify-center gap-2">
              <ArrowDownToLine className="h-5 w-5" />
              <span>Claim</span>
            </div>
            {activeTab === "claim" && (
              <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-purple-600 dark:bg-blue-400 transform origin-left transition-transform duration-200"></span>
            )}
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 flex items-center justify-center overflow-y-auto p-8 bg-white dark:bg-gray-900">
          <div className="w-full max-w-xl">
            {activeTab === "send" ? <PayToEmail /> : <ClaimFromEmail />}
          </div>
        </div>
      </div>
    </div>
  )
}
