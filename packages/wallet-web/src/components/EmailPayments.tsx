import { useState } from "react"
import { Mail, MailCheck, ArrowDownToLine, Loader2 } from "lucide-react"
import cn from "classnames"
import { PayToEmail } from "./PayToEmail"
import { ClaimFromEmail } from "./ClaimFromEmail"

export function EmailPayments() {
  const [activeTab, setActiveTab] = useState<"send" | "claim">("send")

  return (
    <div className="p-6">
      <h1 className="text-2xl font-semibold text-gray-800 dark:text-gray-200 mb-6">
        Email Payments
      </h1>

      <div className="w-full max-w-2xl mx-auto bg-white dark:bg-gray-900 rounded-lg overflow-hidden shadow-sm">
        {/* Tabs */}
        <div className="flex border-b border-gray-200 dark:border-gray-700">
          <button
            onClick={() => setActiveTab("send")}
            className={cn(
              "flex-1 py-4 px-1 text-center font-medium transition-colors relative",
              activeTab === "send"
                ? "text-purple-600 dark:text-blue-500"
                : "text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300"
            )}
          >
            <div className="flex items-center justify-center">
              <Mail className="w-5 h-5 mr-2" />
              <span>Send Payment</span>
            </div>
            {activeTab === "send" && (
              <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-purple-600 dark:bg-blue-500"></span>
            )}
          </button>
          <button
            onClick={() => setActiveTab("claim")}
            className={cn(
              "flex-1 py-4 px-1 text-center font-medium transition-colors relative",
              activeTab === "claim"
                ? "text-purple-600 dark:text-blue-500"
                : "text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300"
            )}
          >
            <div className="flex items-center justify-center">
              <ArrowDownToLine className="w-5 h-5 mr-2" />
              <span>Claim Payment</span>
            </div>
            {activeTab === "claim" && (
              <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-purple-600 dark:bg-blue-500"></span>
            )}
          </button>
        </div>

        {/* Content */}
        <div className="p-4">
          {activeTab === "send" ? <PayToEmail /> : <ClaimFromEmail />}
        </div>
      </div>
    </div>
  )
} 