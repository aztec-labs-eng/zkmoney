import {
  AccountStorage,
  AddSessionKeyParams,
  KernelAccountWalletWithKey,
  RpcRequestMap,
} from "src/backend"
import { shortenAddress } from "src/utils"
import { CopyIconButton } from ".."
import { InfoIcon, Loader2 } from "lucide-react"
import { useState } from "react"
import { PXE } from "@aztec/circuit-types"

type AddSessionKeyProps = {
  params: unknown[]
  accountStorage: AccountStorage
  pxe: PXE | null
  account: KernelAccountWalletWithKey | undefined
  onConfirm: (param: AddSessionKeyParams) => Promise<void>
  onReject: () => Promise<void>
}
export function AddSessionKey({
  params,
  pxe,
  account,
  accountStorage,
  onConfirm,
  onReject,
}: AddSessionKeyProps) {
  const [addSessionKeyParams] = params as Parameters<RpcRequestMap["aztec_add_session_key"]>
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  console.log("addSessionKeyParams: ", addSessionKeyParams)

  // TODO: eventually support some user inputs,
  // like gas price/limit and payment token.
  const handleConfirm = async () => {
    console.log("handleConfirm...")
    setIsLoading(true)
    if (!account || !pxe) {
      console.error("account not found")
      setError("Account not found")
      setIsLoading(false)
      return
    }
    await onConfirm({ account, pxe, accountStorage })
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
      <h2 className="text-xl font-normal text-gray-800 dark:text-white">Add Session Keys</h2>

      <div className="w-full max-w-md my-4 p-4 bg-gray-100 dark:bg-white/10 backdrop-blur-sm rounded-lg max-h-[50vh] overflow-y-auto">
        <div className="flex items-center justify-center gap-2 mb-2">
          <InfoIcon className="w-3 h-3 text-red-500 dark:text-red-400" />
          <p className="text-xs text-center font-normal text-red-500 dark:text-red-400">
            Don't add session keys for apps you don't trust!!
          </p>
        </div>
        <h2 className="mb-2 text-md font-semibold text-gray-800 dark:text-white">
          Session Key Details
        </h2>
        {addSessionKeyParams.targets.map((target, index) => (
          <div className="ml-2 flex flex-col space-y-2">
            {index > 0 && <div className="border-b border-gray-200 dark:border-gray-800 my-2" />}
            <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">
              Session Key #{index + 1}
            </h3>
            <div className="ml-2 flex flex-col space-y-2">
              <div className="flex items-center space-x-4">
                <p className="text-sm font-normal text-gray-800 dark:text-white">
                  <strong>Sender: </strong> {shortenAddress(addSessionKeyParams.from)}
                </p>
                <CopyIconButton text={addSessionKeyParams.from} size={4} position={"right"} />
              </div>
              <div className="flex items-center space-x-4">
                <p className="text-sm font-normal text-gray-800 dark:text-white">
                  <strong>Contract: </strong> {shortenAddress(target)}
                </p>
                <CopyIconButton text={target} size={4} position={"right"} />
              </div>
              <p className="text-sm font-normal text-gray-800 dark:text-white">
                <strong>Function Name: </strong> {addSessionKeyParams.functionNames[index]}
              </p>
              <p className="text-sm font-normal text-gray-800 dark:text-white">
                <strong>Key Type: </strong> Schnorr
              </p>
            </div>
          </div>
        ))}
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
            <p className="text-md text-gray-500 dark:text-gray-400">Adding Session Key...</p>
          </div>
        )}
      </div>
    </>
  )
}
