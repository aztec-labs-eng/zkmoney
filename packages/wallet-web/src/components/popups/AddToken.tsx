import { useState } from "react"
import { type RpcRequestMap } from "@shieldswap/wallet-sdk/internal"
import { shortenAddress } from "src/utils"
import { CopyIconButton } from ".."
import { Loader2 } from "lucide-react"
import { AccountTokenService, UIManager } from "src/backend"

type AddTokenProps = {
  requestParam: Parameters<RpcRequestMap["wallet_watchAssets"]>[0]
  accountTokenService: AccountTokenService
  uiManager: UIManager
}

export function AddToken(params: AddTokenProps) {
  const { requestParam, accountTokenService, uiManager } = params
  console.log("params: ", params)
  console.log("requestParam: ", requestParam)
  const addTokenParams = requestParam as Parameters<RpcRequestMap["wallet_watchAssets"]>[0]
  console.log("addTokenParams: ", addTokenParams)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // TODO: eventually support some user inputs,
  // like gas price/limit and payment token.
  const handleConfirm = async () => {
    console.log("handleConfirm...")

    await uiManager.confirm()
    setIsLoading(true)
    // load 0.5 seconds
    await new Promise((resolve) => setTimeout(resolve, 500))
  }

  const handleReject = async () => {
    console.log("handleReject...")
    setIsLoading(true)
    await uiManager.reject()
    setIsLoading(false)
  }

  return (
    <>
      <h2 className="text-xl font-normal text-gray-800 dark:text-white">Confirm Asset Addition</h2>

      <div className="w-full max-w-md my-4 p-4 bg-gray-100 dark:bg-white/10 backdrop-blur-sm rounded-lg max-h-[50vh] overflow-y-auto">
        <h2 className="mb-2 text-md font-semibold text-gray-800 dark:text-white">Token Details</h2>
        <div className="ml-2 flex flex-col space-y-2">
          {addTokenParams.assets.map((asset, index) => (
            <>
              {addTokenParams.assets.length > 1 && (
                <h2 className="text-md font-semibold text-gray-800 dark:text-white">
                  Asset {index + 1}
                </h2>
              )}
              <p className="text-sm font-normal text-gray-800 dark:text-white">
                <strong>Type: </strong> {asset.type}
              </p>
              <p className="text-sm font-normal text-gray-800 dark:text-white">
                <strong>Name: </strong> {asset.options.name}
              </p>

              <p className="text-sm font-normal text-gray-800 dark:text-white">
                <strong>Symbol: </strong> {asset.options.symbol}
              </p>
              <div className="flex items-center space-x-4">
                <p className="text-sm font-normal text-gray-800 dark:text-white">
                  <strong>Address: </strong> {shortenAddress(asset.options.address)}
                </p>
                <CopyIconButton text={asset.options.address} size={4} position={"right"} />
              </div>
              <p className="text-sm font-normal text-gray-800 dark:text-white">
                <strong>Decimals: </strong> {asset.options.decimals}
              </p>
            </>
          ))}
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
              disabled={isLoading || !accountTokenService}
              className="px-12 py-3 text-lg font-normal bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white rounded-lg hover:bg-purple-100 dark:hover:bg-blue-800 cursor-pointer transition-colors whitespace-nowrap"
            >
              Confirm
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-center gap-2 mb-2">
            <Loader2 className="w-6 h-6 mr-1 animate-spin text-gray-800 dark:text-gray-200" />
            <p className="text-xl text-gray-500 dark:text-gray-400">Adding Token...</p>
          </div>
        )}
      </div>
    </>
  )
}
