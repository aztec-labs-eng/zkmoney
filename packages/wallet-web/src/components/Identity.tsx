import { useState, useEffect } from "react"
import { ZKPassportVerification } from "./zkPassport/ZKPassportVerification"
import { Trash2, Settings, Mail, CreditCardIcon as IdCardIcon } from "lucide-react"
import { useAccountContext } from "src/contexts"
import { AccountStorage, EmailStorage } from "src/backend"
import { AddEmail, RemoveEmailConfirm, AccountsManager } from "./modals"
import { compAddrToAztecAddrStr } from "src/utils"
import { UnlinkEmailModal } from "./modals/UnlinkEmail"
import { UnlinkIdentity } from "./modals/UnlinkIdentity"
import { useEmail } from "src/hooks"

export function Identity() {
  const { kernelAccount } = useAccountContext()
  const [showEmailModal, setShowEmailModal] = useState(false)
  const [registeredEmail, setRegisteredEmail] = useState<string | null>(null)
  const [isLoadingEmail, setIsLoadingEmail] = useState(true)
  const [showAccountsModal, setShowAccountsModal] = useState(false)
  const [selectedAccountIndex, setSelectedAccountIndex] = useState<number | undefined>()
  const [showRemoveEmailModal, setShowRemoveEmailModal] = useState(false)
  const [currentAccount, setCurrentAccount] = useState<{ name: string; address: string } | null>(
    null,
  )
  const [showUnlinkEmailModal, setShowUnlinkEmailModal] = useState(false)
  const [showUnlinkIdentityModal, setShowUnlinkIdentityModal] = useState(false)
  const { emailRegistryService } = useEmail()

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
            const address = await compAddrToAztecAddrStr(account.completeAddress)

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
    loadEmail()
  }, [currentAccount, showEmailModal])

  const handleEmailModalClose = () => {
    setShowEmailModal(false)
  }

  const handleRemoveEmailModalClose = () => {
    setShowRemoveEmailModal(false)
    // Add a small delay to ensure local storage updates are complete
    setTimeout(() => {
      loadEmail()
    }, 100)
  }

  const loadEmail = async () => {
    if (!currentAccount) {
      setRegisteredEmail(null)
      setIsLoadingEmail(false)
      return
    }

    setIsLoadingEmail(true)
    try {
      const email = EmailStorage.getRegisteredEmail(currentAccount.address)
      console.log("email: ", email)

      //check if email actually exists
      if (email && kernelAccount) {
        const isEmail = await emailRegistryService?.getRegisteredAddress(email, kernelAccount)
        if (isEmail == kernelAccount.getAddress().toString()) {
          setRegisteredEmail(email)
        } else {
          setRegisteredEmail(null)
        }
      } else {
        // If no email in local storage or no kernel account, set to null
        setRegisteredEmail(null)
      }
    } catch (error) {
      console.error("Error loading registered email:", error)
      setRegisteredEmail(null)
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
    <div className="p-6 w-full h-full">
      <h1 className="text-2xl font-semibold text-gray-800 dark:text-gray-200 mb-2">Identity</h1>
      <p className="text-gray-600 dark:text-gray-400 mb-8">
        Bring your Aztec account closer to the real world, but privately, using our identity
        solutions
      </p>

      <div className="grid grid-cols-1 gap-8">
        {/* Email Section */}
        <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden h-auto">
          <div className="border-b border-gray-200 dark:border-gray-700 p-6 flex items-center gap-3">
            <div className="bg-purple-100 dark:bg-blue-900/40 p-2 rounded-lg">
              <Mail className="w-5 h-5 text-purple-600 dark:text-blue-400" />
            </div>
            <div>
              <h2 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
                Email Association
              </h2>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {registeredEmail
                  ? "Manage your associated email address"
                  : "Associate an email to receive payments directly to your inbox"}
              </p>
            </div>
          </div>

          <div className="p-6 space-y-6">
            {/* Account Selector */}
            <div className="w-full">
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Account
              </label>
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 w-full">
                <input
                  type="text"
                  value={getAccountDisplay(currentAccount)}
                  readOnly
                  className="w-full p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200"
                />
                <div className="flex-shrink-0">
                  <button
                    onClick={() => setShowAccountsModal(true)}
                    className="flex items-center font-medium gap-2 px-4 py-2 bg-purple-600 dark:bg-blue-600 text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-600 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900"
                  >
                    <Settings className="h-4 w-4" />
                    Switch Account
                  </button>
                </div>
              </div>
            </div>

            {/* Email Display and Actions */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Email Address
              </label>
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 w-full">
                <input
                  type="text"
                  value={isLoadingEmail ? "Loading..." : registeredEmail || ""}
                  readOnly
                  className="w-full p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200"
                  placeholder="No email registered"
                />
                <div className="flex flex-shrink-0 items-center gap-2">
                  <button
                    onClick={() => setShowEmailModal(true)}
                    disabled={isLoadingEmail || !currentAccount}
                    className={`flex items-center gap-2 px-4 py-2 ${
                      registeredEmail
                        ? "bg-purple-600 dark:bg-blue-600"
                        : "bg-purple-500 dark:bg-blue-600"
                    } text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-600 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900 ${
                      isLoadingEmail || !currentAccount ? "opacity-50 cursor-not-allowed" : ""
                    }`}
                  >
                    {registeredEmail ? "Change Email" : "Add Email"}
                  </button>
                  <button
                    onClick={() => setShowRemoveEmailModal(true)}
                    disabled={isLoadingEmail || !currentAccount || !registeredEmail}
                    className={`flex items-center font-normal gap-2 px-4 py-2 ${
                      registeredEmail
                        ? "bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/50"
                        : "bg-red-50/50 dark:bg-red-900/10 text-red-400 dark:text-red-500/50"
                    } rounded-lg transition-colors whitespace-nowrap ${
                      isLoadingEmail || !currentAccount || !registeredEmail
                        ? "opacity-50 cursor-not-allowed"
                        : "cursor-pointer"
                    }`}
                  >
                    <Trash2 className="w-4 h-4" />
                    Remove
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-2 text-sm">
              <button
                onClick={() => setShowUnlinkEmailModal(true)}
                className="text-purple-600 dark:text-blue-400 hover:underline focus:outline-none"
                disabled={!currentAccount}
              >
                Lost access to an old account that was linked to an email? Unlink the email address
                here.
              </button>
            </div>
          </div>
        </div>

        {/* ZK Passport Section */}
        <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 h-auto">
          <div className="border-b border-gray-200 dark:border-gray-700 p-6 flex items-center gap-3">
            <div className="bg-purple-100 dark:bg-blue-900/40 p-2 rounded-lg">
              <IdCardIcon className="w-5 h-5 text-purple-600 dark:text-blue-400" />
            </div>
            <div>
              <h2 className="text-xl font-semibold text-gray-800 dark:text-gray-200">ZKPassport</h2>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Verify your identity privately using your passport or national ID
              </p>
            </div>
          </div>

          <div className="px-4">
            <ZKPassportVerification />
            <div className="px-4 pb-6 text-sm">
              <button
                onClick={() => setShowUnlinkIdentityModal(true)}
                className="text-purple-600 dark:text-blue-400 hover:underline focus:outline-none"
                disabled={!currentAccount}
              >
                Lost access to an old account that was linked to your passport? Unlink the identity
                here.
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Modals */}
      <AccountsManager
        opened={showAccountsModal}
        onClose={() => setShowAccountsModal(false)}
        onDeleteAccount={async (accountIndex) => {
          setShowAccountsModal(false)
        }}
        canAddAccount={false}
      />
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
      <UnlinkEmailModal
        opened={showUnlinkEmailModal}
        onClose={() => setShowUnlinkEmailModal(false)}
        accountAddress={currentAccount?.address}
      />
      <UnlinkIdentity
        opened={showUnlinkIdentityModal}
        onClose={() => setShowUnlinkIdentityModal(false)}
      />
    </div>
  )
}
