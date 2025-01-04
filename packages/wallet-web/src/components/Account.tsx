import { useEffect, useState } from "react"
import {
  PlusCircle,
  Trash,
  ArrowUpDown,
  RefreshCcw,
  ArrowDown,
  GlobeIcon,
  Shield,
  Pencil,
} from "lucide-react"
import { AccountSwitch } from "./modals/AccountSwitch"
import { AccountCreate } from "./modals/AccountCreate"
import { AccountRename } from "./modals/AccountRename"
import { CompleteAddress } from "@aztec/aztec.js"
import { useAccountContext, useAssetContext, useConfigContext } from "src/contexts"
import numeral from "numeral"
import { useIsMobile } from "src/hooks/useIsMobile"
import { UnlockWithPasskey } from "./modals/UnlockWithPasskey"

type TotalBalanceValues = {
  totalCryptoUSD: number
  totalPublicUSD: number
  totalPrivateUSD: number
}

type Account = {
  name: string
  address: string
}

export function Account() {
  const { showWebAuthnModal, kernelAccount, accountExists, accountStorage, recoverSecretKey } =
    useAccountContext()
  const { assets, loadAssets, accountTokenService } = useAssetContext()

  const [totalBalanceValue, setTotalBalanceValue] = useState<TotalBalanceValues | null>(null)

  console.log("totalBalanceValue in Account.tsx: ", totalBalanceValue)

  const { updateSelectedAction } = useConfigContext()

  const [account, setAccount] = useState<Account | null>(null)
  const [accountSwitchModalOpen, setAccountSwitchModalOpen] = useState<boolean>(false)
  const [accountCreateModalOpen, setAccountCreateModalOpen] = useState<boolean>(false)
  const { isMobile } = useIsMobile()

  const [privateBalancePercentage, setPrivateBalancePercentage] = useState<string>("0")
  const [publicBalancePercentage, setPublicBalancePercentage] = useState<string>("0")
  const [accountRenameModalOpen, setAccountRenameModalOpen] = useState<boolean>(false)

  useEffect(() => {
    if (accountExists === false && accountStorage && !account) {
      setAccountCreateModalOpen(true)
    }
  }, [accountStorage, accountExists, account])

  useEffect(() => {
    if (!accountStorage) return

    const currentAccount = accountStorage.getCurrentAccount()
    if (!currentAccount) return

    const address = CompleteAddress.fromString(currentAccount.address).address.toString()

    console.log("address in Account.tsx", address)
    setAccount({
      name: showWebAuthnModal ? " " : currentAccount.name,
      address,
    })

    // kernelAccount just to reflect account changes
  }, [accountStorage, kernelAccount, showWebAuthnModal])

  useEffect(() => {
    ;(async () => {
      await loadAssets()
    })()
  }, [accountTokenService])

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
    if (!accountStorage) return
    const currentIndex = accountStorage.getCurrentIndex()
    if (currentIndex === undefined) return

    accountStorage.setAccountName(currentIndex, newName)
    setAccount((prev) => (prev ? { ...prev, name: newName } : null))
  }

  return (
    <div className="bg-primary/80 dark:bg-blue-900 shadow-md px-4 py-4 mb-6">
      <div className="flex flex-col sm:flex-row justify-between items-center">
        <div className="flex flex-col gap-2 w-full mx-4">
          <div className="flex flex-col w-full sm:w-auto">
            {account ? (
              <div className="flex flex-col sm:flex-row sm:gap-2 sm:justify-between">
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1 group">
                    <h2 className="text-md font-semibold text-white/50 whitespace-nowrap">
                      {account.name}
                    </h2>
                    <button
                      className="p-1 text-gray-200 hover:text-gray-700 rounded-lg hover:bg-gray-100 transition-colors duration-200 opacity-0 group-hover:opacity-100"
                      aria-label="Rename Account"
                      onClick={() => setAccountRenameModalOpen(true)}
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                  </div>
                  <p className="text-xl font-semibold text-white">
                    {numeral(totalBalanceValue?.totalCryptoUSD).format("$0,0.00")}
                  </p>
                </div>
                <div className="flex flex-wrap sm:flex-nowrap items-center space-x-2 w-full sm:w-auto justify-start sm:justify-end">
                  <div className="group relative mb-2 sm:mb-0">
                    <button
                      className="p-2 text-gray-200 hover:text-gray-700 rounded-lg hover:bg-gray-100 transition-colors duration-200"
                      aria-label="Add Account"
                      onClick={() => {
                        updateSelectedAction("receive")
                      }}
                    >
                      <ArrowDown className="w-5 h-5" />
                    </button>
                    <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                      Receive funds
                    </span>
                  </div>
                  <div className="group relative mb-2 sm:mb-0">
                    <button
                      className="p-2 text-gray-200 hover:text-gray-700 rounded-lg hover:bg-gray-100 transition-colors duration-200"
                      aria-label="Add Account"
                      onClick={() => setAccountCreateModalOpen(true)}
                    >
                      <PlusCircle className="w-5 h-5" />
                    </button>
                    <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                      Add Account
                    </span>
                  </div>
                  <div className="group relative mb-2 sm:mb-0">
                    <button
                      className="p-2 text-gray-200 hover:text-gray-700 dark:hover:text-gray-200 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200"
                      aria-label="Remove Account"
                    >
                      <Trash className="w-5 h-5" />
                    </button>
                    <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                      Remove Account
                    </span>
                  </div>
                  <div className="group relative mb-2 sm:mb-0">
                    <button
                      className="p-2 text-gray-200 hover:text-gray-700 rounded-lg hover:bg-gray-100 transition-colors duration-200"
                      aria-label="Switch Account"
                      onClick={() => setAccountSwitchModalOpen(true)}
                    >
                      <ArrowUpDown className="w-5 h-5" />
                    </button>
                    <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                      Switch Account
                    </span>
                  </div>
                  <div className="group relative mb-2 sm:mb-0">
                    <button className="p-2 text-gray-200 hover:text-gray-700 rounded-lg hover:bg-gray-100 transition-colors duration-200">
                      <RefreshCcw
                        className="w-5 h-5"
                        onClick={async () => await recoverSecretKey()}
                      />
                    </button>
                    <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                      Refresh
                    </span>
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
                <p className="text-white font-semibold">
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
                <p className="text-white/50 font-semibold">
                  {numeral(totalBalanceValue?.totalPublicUSD || 0).format("$0,0.00")}
                </p>
                <p className="text-white/50 hidden sm:block text-sm">- Public Balance</p>
              </div>
            </div>
          </div>
        </div>
      </div>
      <AccountSwitch
        opened={accountSwitchModalOpen}
        onClose={() => setAccountSwitchModalOpen(false)}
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
    </div>
  )
}
