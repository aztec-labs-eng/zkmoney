"use client"

import { useState, useEffect } from "react"
import { ChevronDown, ToggleLeft, ToggleRight, Trash2, Settings } from "lucide-react"
import { useUIConfigContext } from "src/contexts"
import { AddEmail } from "../modals/AddEmail"
import { RemoveEmailConfirm } from "../modals/RemoveEmailConfirm"
import { useAccountContext } from "src/contexts/useAccountContext"
import { CompleteAddress } from "@aztec/aztec.js"
import { AccountStorage, EmailStorage } from "src/backend"
import { AccountsManager } from "../modals/AccountsManager"

export function General() {
  const [currency, setCurrency] = useState("USD")
  const { isDarkMode, toggleTheme } = useUIConfigContext()
  const [showEmailModal, setShowEmailModal] = useState(false)
  const { kernelAccount } = useAccountContext()
  const [registeredEmail, setRegisteredEmail] = useState<string | null>(null)
  const [isLoadingEmail, setIsLoadingEmail] = useState(true)
  const [showAccountsModal, setShowAccountsModal] = useState(false)
  const [selectedAccountIndex, setSelectedAccountIndex] = useState<number | undefined>()
  const [showRemoveEmailModal, setShowRemoveEmailModal] = useState(false)
  const [currentAccount, setCurrentAccount] = useState<{ name: string; address: string } | null>(
    null,
  )

  // Load current account
  useEffect(() => {
    const loadCurrentAccount = async () => {
      console.log("Loading current account...")
      const currentIndex = AccountStorage.getCurrentIndex()
      console.log("Current index:", currentIndex)

      if (currentIndex !== undefined) {
        const account = AccountStorage.getAccount(currentIndex)
        console.log("Found account:", account)

        if (account) {
          try {
            // Parse the complete address string to get the actual address
            const completeAddress = await CompleteAddress.fromString(
              account.completeAddress.toString(),
            )
            const address = completeAddress.address.toString()
            console.log("Parsed address:", address)

            setCurrentAccount({
              name: account.name,
              address: address,
            })
            setSelectedAccountIndex(currentIndex)
          } catch (error) {
            console.error("Error parsing complete address:", error)
            // If we can't parse the address, at least show the account name
            setCurrentAccount({
              name: account.name,
              address: "Address unavailable",
            })
          }
        } else {
          console.log("No account found for index:", currentIndex)
          setCurrentAccount(null)
        }
      } else {
        console.log("No current index found")
        setCurrentAccount(null)
      }
    }
    loadCurrentAccount()
  }, [showAccountsModal, kernelAccount])

  // Load email for selected account
  useEffect(() => {
    const loadEmail = () => {
      if (!currentAccount) {
        setRegisteredEmail(null)
        setIsLoadingEmail(false)
        return
      }

      setIsLoadingEmail(true)
      try {
        const email = EmailStorage.getRegisteredEmail(currentAccount.address)
        setRegisteredEmail(email)
      } catch (error) {
        console.error("Error loading registered email:", error)
      } finally {
        setIsLoadingEmail(false)
      }
    }
    loadEmail()
  }, [currentAccount, showEmailModal])

  const handleEmailModalClose = () => {
    setShowEmailModal(false)
  }

  const handleRemoveEmailModalClose = () => {
    setShowRemoveEmailModal(false)
    // Refresh email state after removal
    loadEmail()
  }

  const loadEmail = () => {
    if (!currentAccount) {
      setRegisteredEmail(null)
      setIsLoadingEmail(false)
      return
    }

    setIsLoadingEmail(true)
    try {
      const email = EmailStorage.getRegisteredEmail(currentAccount.address)
      setRegisteredEmail(email)
    } catch (error) {
      console.error("Error loading registered email:", error)
    } finally {
      setIsLoadingEmail(false)
    }
  }

  // Update the account display to show both name and address
  const getAccountDisplay = (account: { name: string; address: string } | null) => {
    if (!account) return "Loading..."
    return `${account.name} (${
      account.address === "Address unavailable"
        ? "..."
        : account.address.slice(0, 6) + "..." + account.address.slice(-4)
    })`
  }

  return (
    <>
      <div className="space-y-8 max-w-full mb-6">
        {/* Currency Selector Section */}
        <div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
          <div className="px-4 flex flex-col md:flex-row md:items-center md:justify-between mb-4">
            <div>
              <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">Currency</h3>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Choose your preferred currency.
              </p>
            </div>

            <div className="relative mt-2 md:mt-0 md:ml-4">
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="block w-full md:w-auto px-4 py-2 pr-10 text-gray-900 bg-white border border-purple-500 dark:border-blue-500 rounded-md appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-800 dark:text-gray-200"
              >
                <option className="pl-2" value="USD">
                  USD - United States Dollar
                </option>
                <option className="pl-2" value="EUR">
                  EUR - Euro
                </option>
                <option className="pl-2" value="GBP">
                  GBP - British Pound
                </option>
              </select>
              <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-2 text-gray-700 dark:text-gray-300">
                <ChevronDown className="h-4 w-4" />
              </div>
            </div>
          </div>
        </div>

        {/* Theme Toggle Section */}
        <div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
          <div className="px-4 flex justify-between items-start mb-2">
            <div className="flex flex-col mb-4">
              <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">Dark Mode</h3>
              <p className="text-sm text-gray-500 dark:text-gray-400">Toggle dark mode.</p>
            </div>

            <div className="flex items-center justify-between mt-2">
              <button
                onClick={toggleTheme}
                className="focus:outline-none"
                aria-label={`Switch to ${isDarkMode ? "light" : "dark"} mode`}
              >
                {isDarkMode ? (
                  <ToggleRight className="w-10 h-10 text-blue-600" />
                ) : (
                  <ToggleLeft className="w-10 h-10 text-gray-400" />
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Email Section */}
        <div className="border-b border-gray-200 dark:border-gray-700 pb-6">
          <div className="px-4">
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">Email</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
              Manage your email settings.
            </p>
          </div>
          <div className="flex flex-col items-start gap-4 px-4">
            {/* Account Selector */}
            <div className="w-full">
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Account
              </label>
              <div className="flex items-center gap-4 w-full">
                <input
                  type="text"
                  value={getAccountDisplay(currentAccount)}
                  readOnly
                  className="w-96 p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200"
                />
                <button
                  onClick={() => setShowAccountsModal(true)}
                  className="flex items-center font-medium gap-2 px-4 py-2 bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white hover:bg-purple-100 dark:hover:bg-blue-800 rounded-lg cursor-pointer transition-colors whitespace-nowrap"
                >
                  <Settings className="h-4 w-4" />
                  Switch Account
                </button>
              </div>
            </div>

            {/* Email Display and Actions */}
            <div className="flex items-center justify-between gap-4 w-full">
              <input
                type="text"
                value={isLoadingEmail ? "Loading..." : registeredEmail || ""}
                readOnly
                className="flex-1 p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200"
                placeholder="No email registered"
              />
              <div className="flex items-center space-x-2 ml-auto">
                <button
                  onClick={() => setShowEmailModal(true)}
                  disabled={isLoadingEmail || !currentAccount}
                  className={`flex items-center font-medium gap-2 px-4 py-2 ${
                    registeredEmail
                      ? "bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white hover:bg-purple-100 dark:hover:bg-blue-800"
                      : "bg-purple-500 dark:bg-blue-600 text-white hover:bg-purple-600 dark:hover:bg-blue-700"
                  } rounded-lg cursor-pointer transition-colors whitespace-nowrap ${
                    isLoadingEmail || !currentAccount ? "opacity-50 cursor-not-allowed" : ""
                  }`}
                >
                  {registeredEmail ? "Change Email" : "Add Email"}
                </button>
                {registeredEmail && (
                  <button
                    onClick={() => setShowRemoveEmailModal(true)}
                    disabled={isLoadingEmail || !currentAccount}
                    className="flex items-center font-medium gap-2 px-4 py-2 bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/50 rounded-lg cursor-pointer transition-colors whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Trash2 className="w-4 h-4" />
                    Remove
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      <AccountsManager opened={showAccountsModal} onClose={() => setShowAccountsModal(false)} />
      <AddEmail
        opened={showEmailModal}
        onClose={handleEmailModalClose}
        currentEmail={registeredEmail}
        selectedAddress={currentAccount?.address}
      />
      {registeredEmail && (
        <RemoveEmailConfirm
          opened={showRemoveEmailModal}
          onClose={handleRemoveEmailModalClose}
          email={registeredEmail}
        />
      )}
    </>
  )
}
