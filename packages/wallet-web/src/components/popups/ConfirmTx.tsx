import { KernelAccountWalletWithKey, SendTransactionParams } from "src/backend"
import { type RpcRequestMap } from "@shieldswap/wallet-sdk/internal"
import { shortenAddress } from "src/utils"
import { CopyIconButton } from ".."
import { ChevronUp, Loader2 } from "lucide-react"
import { useState } from "react"
import { ChevronDown } from "lucide-react"

type ConfirmTxProps = {
  params: unknown[]
  account: KernelAccountWalletWithKey | undefined
  onConfirm: (param: SendTransactionParams) => Promise<void>
  onReject: () => Promise<void>
}
export function ConfirmTx({ params, account, onConfirm, onReject }: ConfirmTxProps) {
  const [sendTxParams] = params as Parameters<RpcRequestMap["aztec_sendTransaction"]>
  const [showArguments, setShowArguments] = useState(false)
  const toggleArguments = () => setShowArguments(!showArguments)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // TODO: eventually support some user inputs,
  // like gas price/limit and payment token.
  const handleConfirm = async () => {
    console.log("handleConfirm...")
    setIsLoading(true)
    if (!account) {
      console.error("account not found")
      setError("Account not found")
      setIsLoading(false)
      return
    }

    await onConfirm({ account })
    setIsLoading(false)
  }

  const handleReject = async () => {
    console.log("handleReject...")
    setIsLoading(true)
    await onReject()
    setIsLoading(false)
  }

  return (
    <>
      <h2 className="text-xl font-normal text-gray-800 dark:text-white">Confirm transaction</h2>

      <div className="w-full max-w-md my-4 p-4 bg-gray-100 dark:bg-white/10 backdrop-blur-sm rounded-lg max-h-[50vh] overflow-y-auto">
        <h2 className="mb-2 text-md font-semibold text-gray-800 dark:text-white">
          Transaction Details
        </h2>
        <div className="ml-2 flex flex-col space-y-2">
          <div className="flex items-center space-x-4">
            <p className="text-sm font-normal text-gray-800 dark:text-white">
              <strong>Sender: </strong> {shortenAddress(sendTxParams.from)}
            </p>
            <CopyIconButton text={sendTxParams.from} size={4} position={"right"} />
          </div>
          <div className="flex items-center space-x-4">
            <p className="text-sm font-normal text-gray-800 dark:text-white">
              <strong>Contract: </strong> {shortenAddress(sendTxParams.calls[0].to)}
            </p>
            <CopyIconButton text={sendTxParams.calls[0].to} size={4} position={"right"} />
          </div>
          {/* <p className="text-sm font-normal text-gray-800 dark:text-white">
            <strong>Method: </strong> {sendTxParams.calls[0].name}
          </p> */}
          <p className="text-sm font-normal text-gray-800 dark:text-white">
            <strong>Selector: </strong> {sendTxParams.calls[0].selector}
          </p>
          <div className="flex flex-col space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-sm text-gray-800 dark:text-white">
                <strong>Arguments:</strong>
              </p>
              <div className="flex items-center space-x-2">
                <p className="text-sm text-gray-800 opacity-50 dark:text-white">Details</p>
                <button
                  onClick={toggleArguments}
                  className="pr-1 hover:bg-gray-200 dark:hover:bg-gray-700 rounded-full transition-colors"
                >
                  {showArguments ? (
                    <ChevronUp size={16} className="text-gray-600 dark:text-gray-300" />
                  ) : (
                    <ChevronDown size={16} className="text-gray-600 dark:text-gray-300" />
                  )}
                </button>
              </div>
            </div>
            {showArguments &&
              sendTxParams.calls[0].args.map((arg, index) => {
                const isShorten =
                  (typeof arg === "string" && arg.startsWith("0x")) ||
                  (typeof arg === "number" && arg > 100000000)
                return (
                  <div className="flex items-center space-x-4">
                    <p
                      key={index}
                      className="text-xs font-normal text-gray-800 dark:text-white ml-2"
                    >
                      {isShorten ? shortenAddress(arg) : arg}
                    </p>
                    <CopyIconButton text={sendTxParams.from} size={3} position={"right"} />
                  </div>
                )
              })}
          </div>
          {/* <p className="text-sm font-normal text-gray-800 dark:text-white">
            <strong>Type: </strong> {sendTxParams.calls[0].type}
          </p> */}
          <p className="text-sm font-normal text-gray-800 dark:text-white">
            <strong>Network Fee:</strong> 0 TST
          </p>
        </div>
      </div>

      {error && (
        <div className="mt-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
          {error}
        </div>
      )}
      <div className="absolute bottom-8 left-8 right-8">
        {!isLoading ? (
          <div className="flex justify-between">
            <button
              onClick={handleReject}
              disabled={isLoading}
              className="px-12 py-3 text-lg font-normal bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600 rounded-lg transition-colors"
            >
              Reject
            </button>
            <button
              onClick={handleConfirm}
              disabled={isLoading || !account}
              className="px-12 py-3 text-lg font-normal bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white rounded-lg hover:bg-purple-100 dark:hover:bg-blue-800 cursor-pointer transition-colors whitespace-nowrap"
            >
              Confirm
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-center gap-2 mb-2">
            <Loader2 className="w-5 h-4 animate-spin text-gray-800 dark:text-gray-200" />
            <p className="text-md text-gray-500 dark:text-gray-400">Sending Transaction...</p>
          </div>
        )}
      </div>
    </>
  )
}
