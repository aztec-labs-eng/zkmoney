import { useState, useEffect } from "react"
import {
  X,
  Trash2,
  Loader2,
  UserCircle,
  PlusCircle,
  SwitchCamera,
  Copy,
  AlertTriangle,
} from "lucide-react"
import {
  shortenAddress,
  getAuthTypeIdToName,
  compAddrToAztecAddrStr,
  useAccountContext,
  AccountStorage,
  AccountState,
  useAssetContext,
} from "@obsidion/front-core"

type AccountsManagerProps = {
  opened: boolean
  onClose: () => void
  onAddAccount?: () => void
  onDeleteAccount?: (completeAddress: string, newCurrentIndex: number | undefined) => Promise<void>
  onDeleteAllAccounts?: () => Promise<void>
  canAddAccount?: boolean
}

// TODO: add secret/signing key type to account
type AccountItem = {
  address: string
  name: string
  type: string
}

export function AccountsManager({
  opened,
  onClose,
  onAddAccount,
  onDeleteAccount,
  onDeleteAllAccounts,
  canAddAccount = true,
}: AccountsManagerProps) {
  const { accountExists, obsidionAccount, switchAccount } = useAccountContext()
  const { loadAssets, setAssets } = useAssetContext()

  const [accounts, setAccounts] = useState<AccountItem[]>([])
  const [currentIndex, setCurrentIndex] = useState<number | undefined>(undefined)
  const [selectedIndex, setSelectedIndex] = useState<number | undefined>(undefined)
  const [deleteConfirmation, setDeleteConfirmation] = useState<number | null>(null)

  const [isSwitching, setIsSwitching] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [copiedAddress, setCopiedAddress] = useState<string | null>(null)

  useEffect(() => {
    ;(async () => {
      if (!obsidionAccount) return

      const loadedAccounts: AccountState[] = await AccountStorage.get().getAccounts()
      const accounts = await Promise.all(
        loadedAccounts.map(async (acc) => ({
          address: await compAddrToAztecAddrStr(acc.completeAddress),
          name: acc.name,
          type: getAuthTypeIdToName(acc.signKeyConfig.type),
        })),
      )
      setAccounts(accounts)
      const index = await AccountStorage.get().getCurrentIndex()
      setCurrentIndex(index)
      setSelectedIndex(index)
    })()
  }, [opened, obsidionAccount])

  const handleConfirm = async () => {
    if (selectedIndex !== undefined && selectedIndex !== currentIndex) {
      console.log("handleConfirm...")
      setIsSwitching(true)
      setAssets([])
      await switchAccount(selectedIndex)
      // loadAssets({
      //   bypassLoadingCheck: true,
      // })
      onClose()
      setIsSwitching(false)
    }
  }

  const handleDeleteAccount = async (index: number) => {
    setIsDeleting(true)
    const completeAddress = (await AccountStorage.get().getAccounts())[index]?.completeAddress
    if (!completeAddress) {
      setIsDeleting(false)
      return
    }

    const address = await compAddrToAztecAddrStr(completeAddress as `0x${string}`)
    if (onDeleteAccount) {
      try {
        const isCurrentAccount = index === currentIndex

        // Update the accounts list
        const loadedAccounts: AccountState[] = await AccountStorage.get().getAccounts()
        const _accounts = (
          await Promise.all(
            loadedAccounts.map(async (acc) => ({
              address: await compAddrToAztecAddrStr(acc.completeAddress),
              name: acc.name,
              type: getAuthTypeIdToName(acc.signKeyConfig.type),
            })),
          )
        ).filter((x) => x.address !== address)

        // Remove the account
        const newCurrentIndex = await AccountStorage.get().removeAccount(index)

        setAccounts(_accounts)
        if (newCurrentIndex !== undefined) {
          setIsSwitching(true)
          await switchAccount(newCurrentIndex)
          setIsSwitching(false)
          await loadAssets({
            skipLocal: true,
            bypassLoadingCheck: true,
          })
        }
        setCurrentIndex(newCurrentIndex)
        setSelectedIndex(newCurrentIndex)

        // Call the onDeleteAccount callback
        await onDeleteAccount(completeAddress, newCurrentIndex)

        // If we deleted the current account and no accounts left, close the modal
        if (isCurrentAccount && _accounts.length === 0) {
          if (onDeleteAllAccounts) {
            await onDeleteAllAccounts()
          }
          onClose()
        }
      } catch (error) {
        console.error("Error deleting account:", error)
      } finally {
        setIsDeleting(false)
        setDeleteConfirmation(null)
      }
    }
  }

  const handleCopyAddress = (address: string) => {
    navigator.clipboard.writeText(address)
    setCopiedAddress(address)
    setTimeout(() => setCopiedAddress(null), 2000)
  }

  if (!opened) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm animate-fadeIn"
      onClick={isSwitching || isDeleting ? undefined : onClose}
    >
      <div
        className="w-full max-w-[600px] rounded-xl bg-white p-6 shadow-2xl dark:bg-gray-800 animate-scaleIn relative"
        onClick={(e) => e.stopPropagation()}
      >
        {deleteConfirmation !== null && (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-white/95 dark:bg-gray-800/95 backdrop-blur-sm rounded-xl animate-fadeIn">
            <div className="w-4/5 max-w-md bg-white dark:bg-gray-700 rounded-lg shadow-lg p-6 border-2 border-gray-200 dark:border-gray-600 animate-scaleIn">
              <div className="mb-4 flex items-center text-red-600 dark:text-red-400">
                <AlertTriangle className="h-6 w-6 mr-2" />
                <h3 className="text-lg font-bold">Delete Account</h3>
              </div>
              <p className="text-gray-700 dark:text-gray-300 mb-5">
                Are you sure you want to delete this account? This action cannot be undone.
                {deleteConfirmation === currentIndex && (
                  <span className="block mt-2 font-semibold text-red-500">
                    Warning: You are deleting your current account. You will be switched to another
                    account if available.
                  </span>
                )}
              </p>
              <div className="flex justify-end space-x-3">
                <button
                  onClick={() => setDeleteConfirmation(null)}
                  className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-600 rounded-md hover:bg-gray-200 dark:hover:bg-gray-500 transition-colors"
                  disabled={isDeleting}
                >
                  Cancel
                </button>
                <button
                  onClick={() => handleDeleteAccount(deleteConfirmation)}
                  className="px-4 py-2 text-sm font-medium text-white bg-red-600 rounded-md hover:bg-red-700 transition-colors flex items-center"
                  disabled={isDeleting}
                >
                  {isDeleting ? (
                    <>
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                      Deleting...
                    </>
                  ) : (
                    "Delete"
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <UserCircle className="h-7 w-7 text-purple-600 dark:text-blue-400" />
            <h2 className="text-2xl font-bold text-gray-900 dark:text-white">My Accounts</h2>
          </div>
          <button
            onClick={onClose}
            className="rounded-full p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-200 transition-colors"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mb-4">
          <p className="text-gray-600 dark:text-gray-300">
            Manage your accounts or switch between them.
          </p>
        </div>

        {!accountExists && accounts.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 space-y-4 text-center">
            <div className="rounded-full bg-gray-100 dark:bg-gray-700 p-4">
              <UserCircle className="h-12 w-12 text-gray-400 dark:text-gray-500" />
            </div>
            <p className="text-gray-500 dark:text-gray-400">No accounts available.</p>
            {canAddAccount && (
              <button
                onClick={() => {
                  if (onAddAccount) {
                    onAddAccount()
                  }
                  onClose()
                }}
                className="mt-2 inline-flex items-center rounded-lg bg-purple-600 px-4 py-2 text-sm font-medium text-white hover:bg-purple-700 dark:bg-blue-600 dark:hover:bg-blue-700 transition-colors"
              >
                <PlusCircle className="h-4 w-4 mr-2" />
                Create Account
              </button>
            )}
          </div>
        ) : accounts.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 space-y-4 text-center">
            <div className="rounded-full bg-gray-100 dark:bg-gray-700 p-4">
              <Loader2 className="h-12 w-12 text-gray-400 dark:text-gray-500 animate-spin" />
            </div>
            <p className="text-gray-500 dark:text-gray-400">Loading accounts...</p>
          </div>
        ) : (
          <div className="space-y-2 max-h-[350px] overflow-y-auto pr-1 custom-scrollbar">
            {accounts.map((account, index) => (
              <div
                key={account.address}
                className="transition-all duration-200"
                style={{
                  opacity: deleteConfirmation !== null ? 0.7 : 1,
                  pointerEvents: deleteConfirmation !== null ? "none" : "auto",
                }}
              >
                <label
                  className={`flex cursor-pointer items-center space-x-3 rounded-md border-2 p-3 transition-all duration-200 hover:shadow-md ${
                    index === selectedIndex
                      ? "border-purple-300 bg-purple-50 dark:border-blue-500 dark:bg-blue-900/50"
                      : "border-gray-200 dark:border-gray-700 hover:border-purple-200 dark:hover:border-blue-700 hover:bg-gray-50 dark:hover:bg-gray-700/50"
                  }`}
                >
                  <input
                    type="radio"
                    checked={index === selectedIndex}
                    onChange={() => setSelectedIndex(index)}
                    className="h-5 w-5 text-purple-600 dark:text-blue-400 focus:ring-purple-500 dark:focus:ring-blue-400"
                  />
                  <div className="flex flex-col flex-grow">
                    <div className="flex items-center">
                      <p className="text-gray-900 dark:text-gray-100 font-semibold">
                        {account.name}
                      </p>
                      {index === currentIndex && (
                        <span className="ml-2 px-2 py-0.5 text-xs text-purple-600 dark:text-blue-400 bg-purple-100 dark:bg-blue-900/60 rounded-full font-medium">
                          Current
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-gray-500 dark:text-gray-400 font-mono mt-1">
                      {shortenAddress(account.address)}
                    </p>
                    <p className="text-xs text-purple-600 dark:text-blue-400 mt-1">
                      Type: {account.type}
                    </p>
                  </div>
                  <div className="flex items-center">
                    <button
                      onClick={(e) => {
                        e.preventDefault()
                        handleCopyAddress(account.address)
                      }}
                      className="p-2 text-gray-400 hover:text-blue-500 dark:text-gray-500 dark:hover:text-blue-400 rounded-md hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors relative"
                      aria-label="Copy address"
                    >
                      <Copy className="w-4 h-4" />
                      {copiedAddress === account.address && (
                        <span className="absolute -top-8 left-1/2 transform -translate-x-1/2 px-2 py-1 bg-gray-800 text-white text-xs rounded whitespace-nowrap">
                          Copied!
                        </span>
                      )}
                    </button>
                    {onDeleteAccount && (
                      <button
                        onClick={(e) => {
                          e.preventDefault()
                          setDeleteConfirmation(index)
                        }}
                        className="p-2 text-gray-400 hover:text-red-500 dark:text-gray-500 dark:hover:text-red-400 rounded-md hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
                        aria-label="Delete account"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </label>
              </div>
            ))}

            {canAddAccount && (
              <button
                onClick={() => {
                  if (onAddAccount) {
                    onAddAccount()
                  }
                  onClose()
                }}
                className="w-full flex items-center justify-center space-x-2 rounded-md border-2 border-dashed border-gray-300 dark:border-gray-600 p-3 hover:border-purple-300 dark:hover:border-blue-500 hover:bg-purple-50 dark:hover:bg-blue-900/50 transition-colors group"
              >
                <PlusCircle className="h-5 w-5 text-gray-400 dark:text-gray-500 group-hover:text-purple-500 dark:group-hover:text-blue-400 transition-colors" />
                <span className="text-gray-600 dark:text-gray-300 group-hover:text-purple-600 dark:group-hover:text-blue-400 transition-colors font-medium">
                  Add New Account
                </span>
              </button>
            )}
          </div>
        )}

        {accounts.length > 0 && (
          <div className="mt-6 flex justify-end space-x-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700 transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={
                selectedIndex === currentIndex ||
                selectedIndex === undefined ||
                isSwitching ||
                deleteConfirmation !== null
              }
              className="inline-flex items-center rounded-lg bg-purple-600 px-4 py-2 text-sm font-medium text-white hover:bg-purple-700 dark:bg-blue-600 dark:hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSwitching ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <SwitchCamera className="h-4 w-4 mr-2" />
              )}
              {isSwitching ? "Switching..." : "Switch Account"}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
