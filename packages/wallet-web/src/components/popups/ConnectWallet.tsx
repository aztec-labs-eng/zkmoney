import { useEffect, useState } from "react"
import { CompleteAddress } from "@aztec/circuits.js"
import { RpcQueueRequest, AccountStorage, RequestAccountsParams } from "src/backend"
import { shortenAddressSm } from "src/utils"

type ConnectWalletProps = {
  currentRequest: RpcQueueRequest
  accountStorage: AccountStorage
  onConfirm: (extraParams: RequestAccountsParams) => void
  onReject: () => void
}

export function ConnectWallet({ accountStorage, onConfirm, onReject }: ConnectWalletProps) {
  const [selectedIndex, setSelectedIndex] = useState<number | undefined>(undefined)
  const [accounts, setAccounts] = useState<
    | {
        id: number
        address: string
        name: string
      }[]
    | null
  >(null)

  useEffect(() => {
    const getAccounts = async () => {
      if (!accountStorage) return
      const accountAddrs = await Promise.all(
        accountStorage.getAccounts().map(async (acc, index) => ({
          id: index,
          address: (await CompleteAddress.fromString(acc.address.toString())).address.toString(),
          name: acc.name,
        })),
      )
      setAccounts(accountAddrs)
      const index = accountStorage.getCurrentIndex()
      if (index !== undefined) {
        setSelectedIndex(index)
      }
    }
    getAccounts()
  }, [accountStorage])

  return (
    <>
      <h2 className="text-xl font-normal text-gray-800 dark:text-white">
        {accounts && accounts.length > 0
          ? "Select account and confirm connection"
          : "Confirm connection"}
      </h2>
      {accounts && accounts.length > 0 && (
        <div className="w-full max-w-md space-y-3 mt-4">
          {accounts.map((account) => (
            <div
              key={account.id}
              onClick={() => setSelectedIndex(account.id)}
              className="flex items-center bg-gray-100 dark:bg-white/10 backdrop-blur-sm rounded-lg p-4 transition-colors hover:bg-gray-200 dark:hover:bg-white/30"
            >
              <input
                type="checkbox"
                id={`account-${account.id}`}
                checked={account.id === selectedIndex}
                readOnly
                className="w-5 h-5 rounded border-gray-300 text-purple-500 dark:text-blue-500 focus:ring-purple-400 dark:focus:ring-blue-400"
              />
              <label
                htmlFor={`account-${account.id}`}
                className="ml-3 text-base font-medium text-gray-800 dark:text-white"
              >
                {account.name}
                {": "} {shortenAddressSm(account.address)}
              </label>
            </div>
          ))}
        </div>
      )}
      <div className="absolute bottom-8 left-8 right-8 flex justify-between">
        <button
          onClick={onReject}
          className="px-12 py-3 text-lg font-normal bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600 rounded-lg transition-colors"
        >
          Reject
        </button>
        <button
          onClick={() => {
            accountStorage.setCurrentIndex(selectedIndex)
            onConfirm({ accountStorage: accountStorage })
          }}
          className="px-12 py-3 text-lg font-normal bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white rounded-lg hover:bg-purple-100 dark:hover:bg-blue-800 cursor-pointer transition-colors whitespace-nowrap"
        >
          Confirm
        </button>
      </div>
    </>
  )
}
