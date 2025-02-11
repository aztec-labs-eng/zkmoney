import { useEffect, useState } from "react"
import { ArrowDownIcon, ArrowUpIcon, Loader2, XIcon } from "lucide-react"
import { AztecAddress, CompleteAddress, FieldsOf, TxReceipt, TxStatus } from "@aztec/aztec.js"
import { shortenAddress } from "src/utils"
import { useAccountContext, useAssetContext, useUIConfigContext } from "src/contexts"
import { CopyIconButton, AddressInput } from "."
import cn from "classnames"
import { Asset, TokenAction, TokenInTxService } from "src/types"
import { KernelAccountWalletWithKey } from "@obsidion/kernel"
import Loader from "./animated/Loader"
import Error from "./animated/Error"
import Valid from "./animated/Valid"

function ReceiveComponent({
  kernelAccount,
  onClose,
}: {
  kernelAccount: KernelAccountWalletWithKey
  onClose: () => void
}) {
  return (
    <div className="fixed inset-y-0 right-0 w-full sm:w-[400px] bg-white dark:bg-gray-900 shadow-xl transform transition-transform duration-300 ease-in-out overflow-y-auto">
      <div className="h-full flex flex-col p-6">
        <div className="flex justify-between items-center mb-6">
          <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">Receive Asset</h2>

          <button
            onClick={onClose}
            className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
            aria-label="Close"
          >
            <XIcon className="w-6 h-6" />
          </button>
        </div>
        <p className="mt-2 mb-4 text-gray-500 dark:text-gray-400">
          This is the address of your Obsidion Account. Deposit funds by copying the address below.
        </p>
        <div className="space-y-6">
          <div className="flex items-center justify-between p-3 bg-gray-100 dark:bg-gray-700 rounded-md">
            <p className="text-sm text-gray-600 dark:text-gray-300 whitespace-pre-wrap break-all">
              {kernelAccount && kernelAccount.getAddress().toString()}
            </p>
            <CopyIconButton text={kernelAccount?.getAddress().toString() ?? ""} size={5} />
          </div>
        </div>
      </div>
    </div>
  )
}

function SendComponent({
  sendType,
  setSendType,
  isLoading,
  recipient,
  setRecipient,
  amount,
  handleAmountChange,
  isShieldOrUnshield,
  selectedAsset,
}: {
  sendType: "public" | "private"
  setSendType: (sendType: "public" | "private") => void
  isLoading: boolean
  recipient: { label: string; value: string }
  setRecipient: (recipient: { label: string; value: string }) => void
  amount: string
  handleAmountChange: (e: React.ChangeEvent<HTMLInputElement>) => void
  isShieldOrUnshield: boolean
  selectedAsset: Asset
}) {
  return (
    <div className="space-y-4">
      <div className="w-full max-w-md mx-auto">
        <div className="flex p-1 space-x-1 bg-gray-100 dark:bg-gray-700 rounded-lg">
          <button
            onClick={() => setSendType("private")}
            disabled={isLoading}
            className={`
        flex-1 px-3 py-1 text-sm font-medium rounded-md transition-colors
        ${
          sendType === "private"
            ? "bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow-sm"
            : "text-gray-500 dark:text-gray-300 hover:text-gray-700 dark:hover:text-gray-100"
        }
      `}
          >
            Private
          </button>
          <button
            onClick={() => setSendType("public")}
            disabled={isLoading}
            className={cn(
              "flex-1 px-3 py-1 text-sm font-medium rounded-md transition-colors",
              sendType === "public"
                ? "bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow-sm"
                : "text-gray-500 dark:text-gray-300 hover:text-gray-700 dark:hover:text-gray-100",
            )}
          >
            Public
          </button>
        </div>
      </div>
      <AddressInput
        value={recipient}
        onChange={setRecipient}
        disabled={isLoading}
        placeholder="Recipient"
      />
      <input
        type="text"
        placeholder="Amount"
        value={amount}
        onChange={handleAmountChange}
        disabled={isLoading}
        className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500"
      />
      {isShieldOrUnshield && selectedAsset && (
        <div className="text-sm text-center text-green-500 dark:text-green-400">
          By specifying the current account as the recipient <br />
          you will send {amount} {selectedAsset.symbol} from{" "}
          <strong>{sendType === "private" ? "public" : "private"}</strong> to{" "}
          <strong>{sendType === "private" ? "private" : "public"}</strong> balance
        </div>
      )}
    </div>
  )
}

type SendTokenInput = {
  sendType: "public" | "private"
  recipient: { label: string; value: string }
  amount: string
}

export function AssetDetails({ onClose }: { onClose: () => void }) {
  const { selectedAction, updateSelectedAction } = useUIConfigContext()
  const { kernelAccount, transactionService } = useAccountContext()
  const { loadAssets, selectedAsset, useTokenActionHook } = useAssetContext()

  const {
    sendTxHash,
    isLoading,
    error,
    setError,
    setSendTxHash,
    sendToken,
    shieldToken,
    unshieldToken,
  } = useTokenActionHook

  const [isShieldOrUnshield, setIsShieldOrUnshield] = useState<boolean>(false)
  const [sendType, setSendType] = useState<"public" | "private">("private")
  const [amount, setAmount] = useState<string>("")
  const [recipient, setRecipient] = useState<{ label: string; value: string }>({
    label: "",
    value: "",
  })

  useEffect(() => {
    if (typeof window !== "undefined") {
      const storedConfig = localStorage.getItem("obsidion_send_token_input")
      if (storedConfig) {
        const config = JSON.parse(storedConfig)
        setSendType(config.sendType)
        setRecipient(config.recipient)
        setAmount(config.amount)
      }
    }
  }, [])

  useEffect(() => {
    if (sendType !== undefined || recipient !== undefined || amount !== undefined) {
      saveSendTokenInput()
    }
  }, [sendType, recipient, amount])

  const saveSendTokenInput = () => {
    const sendTokenInput: SendTokenInput = {
      sendType,
      recipient,
      amount,
    }
    localStorage.setItem("obsidion_send_token_input", JSON.stringify(sendTokenInput))
  }

  useEffect(() => {
    if (!kernelAccount || !recipient.value) return
    const address = kernelAccount.getAddress().toString()

    if (address === recipient.value) {
      setIsShieldOrUnshield(true)
    } else {
      setIsShieldOrUnshield(false)
    }

    console.log("address in AssetDetails.tsx", address)
  }, [kernelAccount, recipient])

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        handleCloseAndReset()
      }
    }
    window.addEventListener("keydown", handleEscape)
    return () => window.removeEventListener("keydown", handleEscape)
  }, [onClose])

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value
    if (value === "" || /^\d*\.?\d*$/.test(value)) {
      setAmount(value)
    }
  }
  const handleBack = () => {
    if (isLoading) return
    updateSelectedAction(undefined)
    handleReset()
  }

  const handleConfirm = async () => {
    console.log(recipient)
    if (!transactionService) {
      setError("Account transaction service not found")
      return
    }

    if (!selectedAsset) {
      setError("No asset selected")
      return
    }

    let result: FieldsOf<TxReceipt> | undefined
    let transactionType = "send"

    const currentAccount = kernelAccount?.getAddress().toString()
    if (currentAccount === recipient.value && sendType === "private") {
      transactionType = "shield"
    } else if (currentAccount === recipient.value && sendType === "public") {
      transactionType = "unshield"
    }

    const recipientAddress = AztecAddress.isAddress(recipient.value)
      ? recipient.value
      : (await CompleteAddress.fromString(recipient.value)).address.toString()

    switch (transactionType) {
      case "send":
        result = await sendToken(
          selectedAsset.address,
          recipientAddress,
          amount,
          sendType === "public",
        )
        break
      case "shield":
        setError("shield not supported due to bugs in redeem")
        result = await shieldToken(selectedAsset.address, recipientAddress, amount)
        break
      case "unshield":
        result = await unshieldToken(selectedAsset.address, recipientAddress, amount)
        break
    }

    if (!result) {
      return
    }

    // add token transaction to account storage
    // TODO: this should be done in token service
    transactionService.addTokenTransaction(
      selectedAction as TokenAction,
      {
        address: selectedAsset.address,
        name: selectedAsset.name,
        symbol: selectedAsset.symbol,
        decimals: selectedAsset.decimals,
        logo: selectedAsset.logo,
        amount: Number(amount),
        price: selectedAsset.price,
      } as TokenInTxService,
      result.status === TxStatus.SUCCESS ? "success" : "failed",
      result.txHash.toString(),
      recipient.value,
    )

    // TODO:
    // if recipient is one of the accounts stored in local storage
    // should update thier "tokens" value...?
    // or better to create a event listener for incoming txs for each acc...?
    // or jsut brute-force actual balance for every load.

    loadAssets(true)
    setRecipient({ label: "", value: "" })
    setAmount("")
  }

  const handleReset = () => {
    setRecipient({ label: "", value: "" })
    setAmount("")
    setSendType("private")
    setError(undefined)
    setSendTxHash(undefined)

    // Clear from localStorage
    localStorage.removeItem("obsidion_send_token_input")
  }

  const handleCloseAndReset = () => {
    updateSelectedAction(undefined)
    handleReset()
    onClose()
  }

  if (!selectedAsset) {
    if (selectedAction === "receive" && kernelAccount) {
      return <ReceiveComponent kernelAccount={kernelAccount} onClose={onClose} />
    }
    return null
  }

  return (
    <div className="fixed inset-y-0 right-0 w-full sm:w-[400px] bg-white dark:bg-gray-900 shadow-xl transform transition-transform duration-300 ease-in-out overflow-y-auto">
      <div className="h-full flex flex-col p-6">
        <div className="flex justify-between items-center mb-6">
          <div className="flex items-center gap-2">
            <span className="text-xl">
              <img src={selectedAsset.logo} alt="logo" className="w-6 h-6" />
            </span>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
              {selectedAsset.name}
            </h2>
          </div>
          <button
            onClick={handleCloseAndReset}
            className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
            aria-label="Close"
          >
            <XIcon className="w-6 h-6" />
          </button>
        </div>

        <div className="space-y-1 mb-6">
          <div className="text-3xl font-bold text-gray-900 dark:text-gray-100">
            ${selectedAsset.price.toFixed(2)}
          </div>
          <div
            className={cn(
              "text-md flex items-center",
              selectedAsset.change >= 0
                ? "text-green-500 dark:text-green-400"
                : "text-red-500 dark:text-red-400",
            )}
          >
            {selectedAsset.change >= 0 ? (
              <ArrowUpIcon className="w-4 h-4 mr-1" />
            ) : (
              <ArrowDownIcon className="w-4 h-4 mr-1" />
            )}
            ${selectedAsset.changeAmount.toFixed(2)} ({selectedAsset.change.toFixed(2)}%)
          </div>
        </div>

        {!isLoading && !sendTxHash && !error && (
          <div className="border-t border-gray-200 dark:border-gray-700 pt-4">
            <SendComponent
              sendType={sendType}
              setSendType={setSendType}
              isLoading={isLoading}
              recipient={recipient}
              setRecipient={setRecipient}
              amount={amount}
              handleAmountChange={handleAmountChange}
              isShieldOrUnshield={isShieldOrUnshield}
              selectedAsset={selectedAsset}
            />
          </div>
        )}

        {isLoading && (
          <div className="flex-col items-center justify-center gap-10 my-auto w-full">
            <Loader className="w-[150px] h-[150px] mx-auto" />
            <p className="text-md text-gray-500 dark:text-gray-400 text-center">
              Sending Transaction...
            </p>
          </div>
        )}

        {!isLoading && error && (
          <div className="flex-col items-center justify-center gap-10 my-auto w-full">
            <Error className="w-[150px] h-[150px] mx-auto" />
            <p className="text-md text-gray-500 dark:text-gray-400 text-center">{error}</p>
          </div>
        )}

        {!isLoading && !error && sendTxHash && (
          <div className="flex-col items-center justify-center gap-4 my-auto w-full">
            <Valid className="w-[150px] h-[150px] mx-auto" />
            <p className="text-md text-gray-500 dark:text-gray-400 mt-10 text-center">
              Transaction Sent!
            </p>
            <div className="my-2 text-sm text-center text-gray-500 dark:text-gray-400 underline">
              {shortenAddress("0x" + sendTxHash)}
            </div>
          </div>
        )}

        <div className="mt-auto">
          {selectedAction && selectedAction !== "receive" && (
            <>
              {!isLoading && !sendTxHash && !error && (
                <div className="flex justify-end gap-2 mb-4">
                  <button
                    onClick={handleCloseAndReset}
                    className={`
                    flex-1 py-2 px-4 rounded-xl font-medium transition-colors
                    ${
                      isLoading
                        ? "bg-gray-300 dark:bg-gray-600 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                        : "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
                    }
                  `}
                  >
                    Back
                  </button>
                  <button
                    onClick={handleConfirm}
                    className={`
                    flex-1 py-2 px-4 rounded-xl font-medium text-white transition-colors
                    ${
                      isLoading
                        ? "bg-purple-300 dark:bg-blue-300 cursor-not-allowed"
                        : "bg-purple-500 hover:bg-purple-600 dark:bg-blue-500 dark:hover:bg-blue-600"
                    }
                  `}
                  >
                    Confirm
                  </button>
                </div>
              )}
              {!isLoading && !!sendTxHash && !error && (
                <div className="flex justify-end gap-2 mb-4">
                  <button
                    onClick={handleReset}
                    className={`
                    flex-1 py-2 px-4 rounded-xl font-medium transition-colors
                    ${
                      isLoading
                        ? "bg-gray-300 dark:bg-gray-600 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                        : "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
                    }
                  `}
                  >
                    New Transaction
                  </button>
                  <button
                    onClick={handleCloseAndReset}
                    className={`
                    flex-1 py-2 px-4 rounded-xl font-medium text-white transition-colors
                    ${
                      isLoading
                        ? "bg-purple-300 dark:bg-blue-300 cursor-not-allowed"
                        : "bg-purple-500 hover:bg-purple-600 dark:bg-blue-500 dark:hover:bg-blue-600"
                    }
                  `}
                  >
                    Close
                  </button>
                </div>
              )}
              {!isLoading && !sendTxHash && !!error && (
                <div className="flex justify-end gap-2 mb-4">
                  <button
                    onClick={handleReset}
                    className={`
                    flex-1 py-2 px-4 rounded-xl font-medium transition-colors
                    ${
                      isLoading
                        ? "bg-gray-300 dark:bg-gray-600 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                        : "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
                    }
                  `}
                  >
                    Try again
                  </button>
                  <button
                    onClick={handleCloseAndReset}
                    className={`
                    flex-1 py-2 px-4 rounded-xl font-medium text-white transition-colors
                    ${
                      isLoading
                        ? "bg-purple-300 dark:bg-blue-300 cursor-not-allowed"
                        : "bg-purple-500 hover:bg-purple-600 dark:bg-blue-500 dark:hover:bg-blue-600"
                    }
                  `}
                  >
                    Close
                  </button>
                </div>
              )}
            </>
          )}
          {!isLoading && !sendTxHash && !error && (
            <div className="border-t border-gray-200 dark:border-gray-700 pt-4">
              <div className="flex justify-between items-center">
                <div className="text-sm text-gray-600 dark:text-gray-400">Balance</div>
                <div className="text-sm text-gray-900 dark:text-gray-100">
                  ${(selectedAsset.balance * selectedAsset.price).toFixed(2)}
                </div>
              </div>
              <div className="flex justify-between items-center mt-1">
                <div className="text-xs text-gray-500 dark:text-gray-400">Private</div>
                <div className="text-xs text-gray-500 dark:text-gray-400">
                  ${(selectedAsset.privateBalance * selectedAsset.price).toFixed(2)}
                </div>
              </div>
              <div className="flex justify-between items-center">
                <div className="text-xs text-gray-500 dark:text-gray-400">Public</div>
                <div className="text-xs text-gray-500 dark:text-gray-400">
                  ${(selectedAsset.publicBalance * selectedAsset.price).toFixed(2)}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
