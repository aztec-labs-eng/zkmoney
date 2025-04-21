import { useEffect, useState } from "react"
import {
  RefreshCcw,
  GlobeIcon,
  Shield,
  WalletCards,
  Loader2,
  ArrowDownLeft,
  ArrowUpRight,
} from "lucide-react"
import { AccountsManager, AccountCreate, AccountRename, ReceiveFunds } from "./modals"
import { useAccountContext, useAssetContext, useUIConfigContext } from "src/contexts"
import numeral from "numeral"
import { TotalBalanceValues, Account } from "src/types"
import { AccountStorage } from "src/backend"

export function AccountDisplay() {
  const { showUnlockModal, kernelAccount, accountExists, activated } = useAccountContext()
  const { assets, loadAssets, assetsLoading, saveSelectedAsset } = useAssetContext()

  const [totalBalanceValue, setTotalBalanceValue] = useState<TotalBalanceValues | null>(null)

  const { isMobile, updateSelectedAction } = useUIConfigContext()

  const [account, setAccount] = useState<Account | null>(null)
  const [accountSwitchModalOpen, setAccountSwitchModalOpen] = useState<boolean>(false)
  const [accountCreateModalOpen, setAccountCreateModalOpen] = useState<boolean>(false)
  const [receiveFundsModalOpen, setReceiveFundsModalOpen] = useState<boolean>(false)
  const [privateBalancePercentage, setPrivateBalancePercentage] = useState<string>("0")
  const [publicBalancePercentage, setPublicBalancePercentage] = useState<string>("0")
  const [accountRenameModalOpen, setAccountRenameModalOpen] = useState<boolean>(false)

  useEffect(() => {
    if (accountExists === false && !account) {
      setAccountCreateModalOpen(true)
    }
  }, [accountExists, kernelAccount, account])

  useEffect(() => {
    const loadAccount = async () => {
      if (!kernelAccount) return

      const currentAccount = AccountStorage.getCurrentAccount()
      if (!currentAccount) return

      const address = currentAccount.completeAddress
      setAccount({
        name: showUnlockModal ? " " : currentAccount.name,
        completeAddress: address,
        activated: activated || currentAccount.activated,
      })
    }

    loadAccount()

    // kernelAccount just to reflect account changes
  }, [kernelAccount, showUnlockModal, activated])

  useEffect(() => {
    if (!assets) return
    const totalCryptoUSD = assets.reduce((acc, asset) => acc + asset.balance * asset.price, 0)
    const totalPublicUSD = assets.reduce((acc, asset) => acc + asset.publicBalance * asset.price, 0)
    const totalPrivateUSD = assets.reduce(
      (acc, asset) => acc + asset.privateBalance * asset.price,
      0,
    )

    setTotalBalanceValue({ totalCryptoUSD, totalPublicUSD, totalPrivateUSD })
  }, [assets])

  useEffect(() => {
    if (!totalBalanceValue) return

    if (totalBalanceValue.totalCryptoUSD === 0) {
      setPrivateBalancePercentage("50")
      setPublicBalancePercentage("50")
    } else {
      const privateBalancePercentage = (
        ((totalBalanceValue?.totalPrivateUSD || 0) /
          ((totalBalanceValue?.totalPrivateUSD || 0) + (totalBalanceValue?.totalPublicUSD || 0))) *
        100
      ).toFixed(2)

      const publicBalancePercentage = (
        ((totalBalanceValue?.totalPublicUSD || 0) /
          ((totalBalanceValue?.totalPrivateUSD || 0) + (totalBalanceValue?.totalPublicUSD || 0))) *
        100
      ).toFixed(2)

      setPrivateBalancePercentage(privateBalancePercentage)
      setPublicBalancePercentage(publicBalancePercentage)
    }
  }, [totalBalanceValue])

  const handleRename = async (newName: string) => {
    if (!kernelAccount) return
    const currentIndex = AccountStorage.getCurrentIndex()
    if (currentIndex === undefined) return

    AccountStorage.setAccountName(currentIndex, newName)
    setAccount((prev) => (prev ? { ...prev, name: newName } : null))
  }

  const handleRefresh = async () => {
    await loadAssets()
  }

  return (
    <div className="bg-primary/80 dark:bg-blue-900 shadow-md px-4 py-4 my-6 rounded-xl mx-6">
      <div className="flex flex-col sm:flex-row justify-between items-center">
        <div className="flex flex-col gap-2 w-full mx-4">
          <div className="flex flex-col w-full sm:w-auto">
            {account ? (
              <div className="flex flex-col sm:flex-row sm:gap-2 sm:justify-between w-full">
                <div className="flex flex-col gap-2 mb-4 w-full">
                  <div className="flex gap-2 mb-2 items-center w-full">
                    <div className="group relative">
                      <button
                        onClick={() => setAccountRenameModalOpen(true)}
                        className="flex items-center gap-1 hover:bg-gray-100/10 transition-colors duration-200 rounded-lg p-1"
                      >
                        <h2 className="text-xl font-semibold text-white whitespace-nowrap">
                          {account.name}
                        </h2>
                      </button>
                      <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                        Rename Account
                      </span>
                    </div>
                    <div className="flex gap-2 items-center w-full">
                      <div className="group relative">
                        <button
                          className="p-2 dark:text-gray-200 text-gray-700 rounded-lg bg-gray-50 dark:bg-gray-800 transition-colors duration-200"
                          aria-label="Switch Account"
                          onClick={() => setAccountSwitchModalOpen(true)}
                        >
                          <WalletCards className="w-5 h-5" />
                        </button>
                        <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                          View Accounts
                        </span>
                      </div>
                      {!account.activated && (
                        <div className="group relative">
                          <div
                            className={
                              "ml-2 px-4 py-1 rounded-md text-sm font-medium bg-yellow-100/20 text-yellow-300"
                            }
                          >
                            Not Activated
                          </div>
                          <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                            Obsidion Accounts are activated 4-6 minutes after the deployment. <br />
                            During this time, accounts can't send any transactions but can still
                            receive funds.
                          </span>
                        </div>
                      )}
                      <div className="group relative ml-auto">
                        <button
                          className="p-2 dark:text-gray-200 text-gray-700 rounded-lg bg-gray-50 dark:bg-gray-800 transition-colors duration-200"
                          aria-label="Refresh"
                        >
                          {assetsLoading ? (
                            <Loader2 className="w-5 h-5 animate-spin" />
                          ) : (
                            <RefreshCcw className="w-5 h-5" onClick={handleRefresh} />
                          )}
                        </button>
                        <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                          {assetsLoading ? "Loading..." : "Refresh"}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="flex gap-4 sm:gap-6 items-center">
                    <p className="text-[3rem] leading-[3rem] sm:text-[4rem] sm:leading-[4rem] font-light text-white">
                      {numeral(totalBalanceValue?.totalCryptoUSD).format("$0,0.00")}
                    </p>
                    <div className="flex gap-2 sm:gap-4">
                      <div className="flex gap-2">
                        <div className="group relative">
                          <button
                            className="py-2 px-2 text-primary/80 dark:text-blue-900 flex items-center gap-2 rounded-lg bg-gray-100 hover:bg-gray-300 transition-colors duration-200"
                            aria-label="Receive funds"
                            onClick={() => {
                              setReceiveFundsModalOpen(true)
                            }}
                          >
                            <ArrowDownLeft className="w-6 h-6 sm:w-8 sm:h-8" />
                          </button>
                          <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                            Receive funds
                          </span>
                        </div>
                      </div>
                      {assets && assets.length > 0 && (
                        <div className="flex gap-2">
                          <div className="group relative">
                            <button
                              className="py-2 px-2 text-primary/80 dark:text-blue-900 flex items-center gap-2 rounded-lg bg-gray-100 hover:bg-gray-300 transition-colors duration-200"
                              aria-label="Send funds"
                              onClick={() => {
                                updateSelectedAction("send")
                                if (assets) {
                                  saveSelectedAsset(assets[0])
                                }
                              }}
                            >
                              <ArrowUpRight className="w-6 h-6 sm:w-8 sm:h-8" />
                            </button>
                            <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                              Send funds
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <h2 className="mb-1 text-md font-medium text-white/50">No Account Found</h2>
            )}
          </div>
          <div className="w-full rounded-lg flex flex-row gap-2">
            <div
              className="flex flex-col gap-2"
              style={{
                width: isMobile ? "auto" : `${privateBalancePercentage}%`,
                minWidth: "fit-content",
              }}
            >
              <div className="bg-white hidden sm:block h-1 rounded-lg font-semibold" />
              <div className="flex items-center gap-1">
                <Shield className="w-4 h-4 text-white" />
                <p className="text-white font-light">
                  {numeral(totalBalanceValue?.totalPrivateUSD || 0).format("$0,0.00")}
                </p>
                <p className="text-white/50 hidden sm:block text-sm mr-2">- Private Balance</p>
              </div>
            </div>
            <div
              className="flex flex-col gap-2"
              style={{
                width: isMobile ? "auto" : `${publicBalancePercentage}%`,
                minWidth: "fit-content",
              }}
            >
              <div className="bg-white/50 hidden sm:block h-1 rounded-lg font-semibold" />
              <div className="flex items-center gap-1">
                <GlobeIcon className="w-4 h-4 text-white/50" />
                <p className="text-white/50 font-light">
                  {numeral(totalBalanceValue?.totalPublicUSD || 0).format("$0,0.00")}
                </p>
                <p className="text-white/50 hidden sm:block text-sm">- Public Balance</p>
              </div>
            </div>
          </div>
        </div>
      </div>
      <AccountsManager
        opened={accountSwitchModalOpen}
        onClose={() => setAccountSwitchModalOpen(false)}
        onAddAccount={() => setAccountCreateModalOpen(true)}
        onDeleteAccount={async (accountCompleteAddress) => {}}
      />
      <AccountCreate
        opened={accountCreateModalOpen}
        onClose={() => setAccountCreateModalOpen(false)}
      />
      <AccountRename
        opened={accountRenameModalOpen}
        onClose={() => setAccountRenameModalOpen(false)}
        onSave={handleRename}
        currentName={account?.name || ""}
      />
      <ReceiveFunds
        opened={receiveFundsModalOpen}
        onClose={() => setReceiveFundsModalOpen(false)}
      />
    </div>
  )
}
