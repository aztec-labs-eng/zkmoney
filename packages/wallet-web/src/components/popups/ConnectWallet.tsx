import { useEffect, useState } from "react"
import { CompleteAddress } from "@aztec/circuits.js"
import { AccountStorage, ConnectParams, RpcRequestMap } from "src/backend"
import { shortenAddress } from "src/utils"
import { Globe, ChevronDown, Loader2 } from "lucide-react"
import { ToggleLeft, ToggleRight } from "lucide-react"

// TODO: show permissions from the rpc request param.
// meaning converting DappPermissions to the permissions object.

type ConnectWalletProps = {
  params: unknown[]
  accountStorage: AccountStorage
  onConfirm: (extraParams: ConnectParams) => Promise<void>
  onReject: () => void
}

const defaultPermissions = {
  chains: {
    testnet: true,
  },
  methods: {
    aztec_execute: true,
    aztec_simulate: true,
    aztec_addNote: false,
    aztec_addContact: true,
  },
  events: {
    accountsChanged: true,
  },
}

type Permissions = {
  chains: {
    [key: string]: boolean
  }
  methods: {
    [key: string]: boolean
  }
  events: {
    [key: string]: boolean
  }
}

const convertChainToNumber = (chain: string) => {
  if (chain === "testnet") {
    return 1
  } else {
    throw new Error("Not supported chain: " + chain)
  }
}

export function ConnectWallet({ params, accountStorage, onConfirm, onReject }: ConnectWalletProps) {
  const [connectParams] = params as Parameters<RpcRequestMap["aztec_connect"]>
  const appInfo = {
    name: connectParams.name,
    url: connectParams.url,
  }
  const [selectedIndexes, setSelectedIndexes] = useState<number[]>([])
  const [accounts, setAccounts] = useState<
    | {
        id: number
        address: string
        completeAddress: string
        name: string
      }[]
    | null
  >(null)
  const [permissions, setPermissions] = useState<Permissions>(defaultPermissions)
  const [showMoreAccounts, setShowMoreAccounts] = useState(false)
  const [showPermissions, setShowPermissions] = useState(false)
  const [expandedPermissions, setExpandedPermissions] = useState<{
    chains: boolean
    methods: boolean
    events: boolean
  }>({
    chains: false,
    methods: false,
    events: false,
  })
  const [isLoading, setIsLoading] = useState(false)

  useEffect(() => {
    const accountsFromStorage = accountStorage.getAccounts()
    const currentIdx = accountStorage.getCurrentIndex()
    let accountAddrs = accountsFromStorage.map((acc, index) => ({
      id: index,
      address: CompleteAddress.fromString(acc.address.toString()).address.toString(),
      completeAddress: acc.address.toString(),
      name: acc.name,
    }))

    if (currentIdx !== undefined && currentIdx >= 0 && currentIdx < accountAddrs.length) {
      const [currentAccount] = accountAddrs.splice(currentIdx, 1)
      accountAddrs.unshift(currentAccount)
      setSelectedIndexes([currentIdx])
    }

    setAccounts(accountAddrs)
  }, [accountStorage])

  const togglePermission = (key: keyof Permissions, item: string | number) => {
    setPermissions((prev) => ({
      ...prev,
      [key]: {
        ...prev[key],
        [item]: !prev[key][item],
      },
    }))
  }

  const toggleExpand = (key: keyof Permissions) => {
    setExpandedPermissions((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const handleSelectAccount = (index: number) => {
    if (selectedIndexes.includes(index)) {
      setSelectedIndexes(selectedIndexes.filter((i) => i !== index))
    } else {
      setSelectedIndexes([...selectedIndexes, index])
    }
  }

  const handleConfirm = async () => {
    setIsLoading(true)
    permissions.chains
    accountStorage.setCurrentIndex(selectedIndexes[0])

    const connectionResponse = {
      permissions: {
        chains: Object.keys(permissions.chains)
          .filter((key) => permissions.chains[key] === true)
          .map(convertChainToNumber),
        methods: Object.keys(permissions.methods).filter(
          (key) => permissions.methods[key] === true,
        ),
        events: Object.keys(permissions.events).filter((key) => permissions.events[key] === true),
      },
      accounts:
        selectedIndexes.length > 0
          ? accounts
              ?.filter((acc) => selectedIndexes.includes(acc.id))
              .map((acc) => ({
                address: acc.completeAddress,
                chainId: 1,
              }))
          : undefined,
    } as ConnectParams

    await onConfirm(connectionResponse)
    setIsLoading(false)
  }

  return (
    <>
      <div className="flex flex-col flex-1 items-center space-y-4">
        <h2 className="font-normal text-gray-800 dark:text-white mb-2">
          Select accounts and confirm connection
        </h2>

        <div className="flex flex-col items-center space-y-1 min-w-[350px] text-center bg-gray-100 dark:bg-white/10 backdrop-blur-sm rounded-lg p-2">
          <div className="flex items-center gap-2">
            <Globe className="w-4 h-4 text-gray-600 dark:text-gray-300" />
            <h3 className="text-md font-semibold text-gray-800 dark:text-white">{appInfo.name}</h3>
          </div>
          <p className="text-xs text-gray-600 dark:text-gray-300">{appInfo.url}</p>
        </div>

        <div className="bg-gray-100 dark:bg-white/10 backdrop-blur-sm rounded-lg p-2 min-w-[350px]">
          <div className="flex items-center justify-between px-2 mb-2">
            <h3 className="text-md font-semibold text-gray-800 dark:text-white">Accounts</h3>
            <div
              className="flex justify-between items-center cursor-pointer"
              onClick={() => setShowMoreAccounts(!showMoreAccounts)}
            >
              <div className="group relative">
                <ChevronDown
                  className={`w-4 h-4 text-gray-600 dark:text-gray-300 transition-transform ${
                    showMoreAccounts ? "transform rotate-180" : ""
                  }`}
                />
                <span className="absolute right-full top-1/2 transform -translate-y-1/2 mr-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                  Show more accounts
                </span>
              </div>
            </div>
          </div>

          {accounts && accounts.length > 0 && (
            <div className="space-y-2 mb-2">
              {(showMoreAccounts ? accounts : accounts.slice(0, 1)).map((account) => (
                <div
                  key={account.id}
                  onClick={() => handleSelectAccount(account.id)}
                  className="flex items-center bg-gray-200 dark:bg-white/10 backdrop-blur-sm rounded-lg p-3 transition-colors hover:bg-gray-300 dark:hover:bg-white/30 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    id={`account-${account.id}`}
                    checked={selectedIndexes.includes(account.id)}
                    readOnly
                    className="w-4 h-4 rounded border-gray-300 text-purple-500 dark:text-blue-500 focus:ring-purple-400 dark:focus:ring-blue-400"
                  />
                  <label
                    htmlFor={`account-${account.id}`}
                    className="ml-3 text-sm text-base font-medium text-gray-800 dark:text-white"
                  >
                    {account.name}
                    {": "} {shortenAddress(account.address)}
                  </label>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-gray-100 dark:bg-white/10 backdrop-blur-sm rounded-lg p-2 min-w-[350px]">
          <div className="flex items-center justify-between px-2 mb-2">
            <h3 className="text-md font-semibold text-gray-800 dark:text-white">Permissions</h3>
            <div
              className="flex justify-between items-center cursor-pointer"
              onClick={() => setShowPermissions(!showPermissions)}
            >
              <div className="group relative">
                <ChevronDown
                  className={`w-4 h-4 text-gray-600 dark:text-gray-300 transition-transform ${
                    showPermissions ? "transform rotate-180" : ""
                  }`}
                />
                <span className="absolute right-full top-1/2 transform -translate-y-1/2 mr-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                  Show permissions
                </span>
              </div>
            </div>
          </div>
          <div className="space-y-2 mb-2">
            {showPermissions &&
              (Object.keys(permissions) as Array<keyof Permissions>).map((key) => (
                <div key={key} className="bg-gray-200 dark:bg-white/10  rounded-lg py-3 px-4">
                  <div
                    className="flex justify-between items-center cursor-pointer"
                    onClick={() => toggleExpand(key)}
                  >
                    <span className="text-base text-sm font-medium text-gray-800 dark:text-white capitalize">
                      {key}
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 text-gray-600 dark:text-gray-300 transition-transform ${
                        expandedPermissions[key] ? "transform rotate-180" : ""
                      }`}
                    />
                  </div>
                  {expandedPermissions[key] && (
                    <div className="mt-2 px-2 space-y-1">
                      {Object.keys(permissions[key]).map((item, index) => (
                        <div key={index} className="flex justify-between items-center">
                          <span className="text-sm text-gray-600 dark:text-gray-300">
                            {"- "}
                            {key === "methods" ? item.replace("aztec_", "") : item}
                          </span>
                          <button
                            onClick={() => togglePermission(key, item)}
                            className="focus:outline-none"
                          >
                            {permissions[key][item] ? (
                              <ToggleRight className="w-6 h-6 text-purple-500 dark:text-blue-500" />
                            ) : (
                              <ToggleLeft className="w-6 h-6 text-gray-400 dark:text-gray-500" />
                            )}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
          </div>
        </div>
      </div>

      <div
        className={`flex justify-between gap-8 ${
          showMoreAccounts || showPermissions ? "mt-11" : "mt-24"
        }`}
      >
        {!isLoading ? (
          <>
            <button
              onClick={onReject}
              className="px-12 py-3 text-lg font-normal bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600 rounded-lg transition-colors"
            >
              Reject
            </button>
            <button
              onClick={handleConfirm}
              className="px-12 py-3 text-lg font-normal bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white rounded-lg hover:bg-purple-100 dark:hover:bg-blue-800 cursor-pointer transition-colors whitespace-nowrap"
            >
              Confirm
            </button>
          </>
        ) : (
          <div className="flex items-center justify-center gap-2">
            <Loader2 className="w-5 h-5 animate-spin text-gray-800 dark:text-gray-200" />
            <p className="text-lg text-gray-500 dark:text-gray-400">Connecting...</p>
          </div>
        )}
      </div>
    </>
  )
}
