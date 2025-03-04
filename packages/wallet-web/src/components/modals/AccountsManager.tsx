import { useState, useEffect } from "react"
import { CompleteAddress } from "@aztec/aztec.js"
import { shortenAddress } from "src/utils"
import { X, Trash2, Loader2 } from "lucide-react"
import { useAccountContext, useAssetContext } from "src/contexts"
import { AccountStorage } from "src/backend"

type AccountsManagerProps = {
  opened: boolean
  onClose: () => void
  onSwitch?: (index: number) => Promise<void>
  onAddAccount?: () => void
  onDeleteAccount?: (accountCompleteAddress: string) => Promise<void>
}

// TODO: add secret/signing key type to account
type Account = {
  address: string
  name: string
}

export function AccountsManager({
  opened,
  onClose,
  onSwitch,
  onAddAccount,
  onDeleteAccount,
}: AccountsManagerProps) {
  const { kernelAccount, switchAccount } = useAccountContext()
  const { loadAssets, abortBalanceLoading } = useAssetContext()

  const [accounts, setAccounts] = useState<Account[]>([])
  const [currentIndex, setCurrentIndex] = useState<number | undefined>(undefined)
  const [selectedIndex, setSelectedIndex] = useState<number | undefined>(undefined)

  const [isSwitching, setIsSwitching] = useState(false)

  useEffect(() => {
    ;(async () => {
      if (!kernelAccount) return

      const loadedAccounts = AccountStorage.getAccounts()
      const accounts = await Promise.all(
        loadedAccounts.map(async (acc) => ({
          address: (await CompleteAddress.fromString(acc.completeAddress)).address.toString(),
          name: acc.name,
        })),
      )
      setAccounts(accounts)
      const index = AccountStorage.getCurrentIndex()
      setCurrentIndex(index)
      setSelectedIndex(index)
    })()
  }, [opened, kernelAccount])

  const handleConfirm = async () => {
    if (selectedIndex !== undefined && selectedIndex !== currentIndex) {
      console.log("handleConfirm...")
      setIsSwitching(true)
      await switchAccount(selectedIndex)
      await abortBalanceLoading()
      onClose()
      setIsSwitching(false)
    }
  }

  if (!opened) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[600px] rounded-lg bg-white p-6 shadow-xl dark:bg-gray-800">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Accounts Manager</h2>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          >
            <X className="h-6 w-6" />
            <span className="sr-only">Close</span>
          </button>
        </div>

        {accounts.length === 0 ? (
          <p className="text-gray-500 dark:text-gray-400">No accounts available.</p>
        ) : (
          <div className="space-y-2">
            {accounts.map((account, index) => (
              <label
                key={account.address}
                className={`flex cursor-pointer items-center space-x-3 rounded-md border-2 border-transparent p-3 ${
                  index === selectedIndex
                    ? "border-purple-300 bg-purple-50 dark:border-blue-500 dark:bg-blue-900/50"
                    : "hover:bg-gray-50 dark:hover:bg-gray-700/50"
                }`}
              >
                <input
                  type="radio"
                  checked={index === selectedIndex}
                  onChange={() => setSelectedIndex(index)}
                  className="h-5 w-5 text-purple-600 dark:text-blue-400"
                />
                <div className="flex flex-col flex-grow">
                  <p className="text-gray-900 dark:text-gray-100">
                    <span className="font-semibold">{account.name}</span>
                    {index === currentIndex && (
                      <span className="ml-2 text-sm text-purple-600 dark:text-blue-400 font-semibold">
                        Current
                      </span>
                    )}
                  </p>
                  <p className="text-gray-500 dark:text-gray-100/50">
                    {shortenAddress(account.address)}
                  </p>
                </div>
                {onDeleteAccount && index !== currentIndex && (
                  <button
                    onClick={async (e) => {
                      e.preventDefault()
                      if (
                        window.confirm(
                          "Are you sure you want to delete this account? This action cannot be undone.",
                        )
                      ) {
                        const accountCompleteAddress =
                          AccountStorage.getAccount(index)?.completeAddress
                        if (accountCompleteAddress) {
                          onDeleteAccount(accountCompleteAddress)

                          // TODO: this breaks the app. commented-out for now.
                          // await AccountStorage.removeAccount(index)
                          // setAccounts((prev) =>
                          //   prev.filter((x) => x.address !== accountCompleteAddress),
                          // )
                          // loadAssets()
                        }
                      }
                    }}
                    className="p-2 text-gray-400 hover:text-red-500 dark:text-gray-500 dark:hover:text-red-400 rounded-md hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
                    aria-label="Delete account"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </label>
            ))}

            <button
              onClick={() => {
                if (onAddAccount) {
                  onAddAccount()
                }
                onClose()
              }}
              className="w-full flex items-center justify-center space-x-2 rounded-md border-2 border-dashed border-gray-300 dark:border-gray-600 p-3 hover:border-purple-300 dark:hover:border-blue-500 hover:bg-purple-50 dark:hover:bg-blue-900/50 transition-colors"
            >
              <span className="text-2xl text-gray-400 dark:text-gray-500">+</span>
              <span className="text-gray-600 dark:text-gray-300">Add New Account</span>
            </button>
          </div>
        )}

        <div className="mt-6 flex justify-end space-x-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-50 dark:text-blue-400 dark:hover:bg-blue-900"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={selectedIndex === currentIndex || selectedIndex === null || isSwitching}
            className="text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap px-4 py-2 text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center"
          >
            {isSwitching ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
            {isSwitching ? "Switching..." : "Switch Account"}
          </button>
        </div>
      </div>
    </div>
  )
}
