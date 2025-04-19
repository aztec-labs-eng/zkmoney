import { useState, useEffect } from "react"
import { Mail, MailCheck, ArrowDownToLine, Loader2 } from "lucide-react"
import cn from "classnames"
import { PayToEmail } from "./PayToEmail"
import { ClaimFromEmail } from "./ClaimFromEmail"
import { useLocation } from "react-router-dom"
import { useAccountContext } from "src/contexts"

export function EmailPayments() {
  const [activeTab, setActiveTab] = useState<"send" | "claim">("send")
  const location = useLocation()
  
  // Check for claim parameters in URL and auto-switch to claim tab when needed
  useEffect(() => {
    // Check both regular query params and hash params
    const searchParams = new URLSearchParams(location.search)
    const hashParams = location.hash ? new URLSearchParams(location.hash.split('?')[1] || '') : new URLSearchParams()
    
    const hasSecret = searchParams.has('secret') || hashParams.has('secret')
    const hasSender = searchParams.has('sender') || hashParams.has('sender')
    const hasPartial = searchParams.has('partial') || hashParams.has('partial')
    const tabParam = searchParams.get('tab') || hashParams.get('tab')
    const hasCode = searchParams.has('code') // Check if we have a Google auth code
    
    // If tab parameter is specified, switch to that tab
    if (tabParam === 'claim') {
      console.log('[EmailPayments] Switching to claim tab due to tab parameter')
      setActiveTab("claim")
    }
    // If we detect claim parameters, switch to claim tab
    else if (hasSecret && hasSender && hasPartial) {
      console.log('[EmailPayments] Detected claim parameters in URL, switching to claim tab')
      setActiveTab("claim")
    }
    // If we have a code parameter and stored intent is claim, switch to claim tab
    else if (hasCode && localStorage.getItem('email_payments_intent') === 'claim') {
      console.log('[EmailPayments] Detected auth code with claim intent, switching to claim tab')
      setActiveTab("claim")
    }
    
    // Clean up localStorage after checking
    if (hasCode) {
      localStorage.removeItem('email_payments_intent')
    }
  }, [location])

  return (
    <div className="flex flex-col h-[85vh] w-2/3 mx-auto">
      <h1 className="text-2xl font-semibold text-gray-800 dark:text-gray-200 p-6 pb-4">
        Email Payments
      </h1>

      <div className="flex-1 flex flex-col w-full max-w-2xl mx-auto bg-white dark:bg-gray-900 rounded-lg overflow-hidden shadow-sm">
        {/* Tabs */}
        <div className="flex border-b border-gray-200 dark:border-gray-700">
          <button
            onClick={() => setActiveTab("send")}
            className={cn(
              "flex-1 py-4 text-center font-medium transition-colors relative",
              activeTab === "send"
                ? "text-purple-600 dark:text-blue-400"
                : "text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300"
            )}
          >
            <Mail className="inline-block mr-2 h-5 w-5" />
            Send
            {activeTab === "send" && (
              <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-purple-600 dark:bg-blue-400"></span>
            )}
          </button>
          <button
            onClick={() => setActiveTab("claim")}
            className={cn(
              "flex-1 py-4 text-center font-medium transition-colors relative",
              activeTab === "claim"
                ? "text-purple-600 dark:text-blue-400"
                : "text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300"
            )}
          >
            <ArrowDownToLine className="inline-block mr-2 h-5 w-5" />
            Claim
            {activeTab === "claim" && (
              <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-purple-600 dark:bg-blue-400"></span>
            )}
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 flex items-center justify-center overflow-y-auto p-6">
          {activeTab === "send" ? <PayToEmail /> : <ClaimFromEmail />}
        </div>
      </div>
    </div>
  )
} 