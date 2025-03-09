import { KernelAccountWalletWithKey, UIManager } from "src/backend"
import { SerializedFunctionCall } from "@shieldswap/wallet-sdk/internal"
import { shortenAddress } from "src/utils"
import { CopyIconButton } from ".."
import { ChevronUp, Loader2, ChevronDown } from "lucide-react"
import { useState } from "react"

type ConfirmAuthWitProps = {
  authWitnesses: {
    caller: string
    action: SerializedFunctionCall
  }[]
  account: KernelAccountWalletWithKey
  uiManager: UIManager
}

export function ConfirmAuthWit({ authWitnesses, account, uiManager }: ConfirmAuthWitProps) {
  const [showArguments, setShowArguments] = useState(false)
  const toggleArguments = () => setShowArguments(!showArguments)
  const [isLoading, setIsLoading] = useState(false)

  // TODO: eventually support some user inputs,
  // like gas price/limit and payment token.
  const handleConfirm = async () => {
    console.log("handleConfirm...")
    await uiManager.confirm()
    setIsLoading(true)
  }

  const handleReject = async () => {
    console.log("handleReject...")
    await uiManager.reject()
  }

  return (
    <>
      <h2 className="text-xl font-normal text-gray-800 dark:text-white">Confirm AuthWitness</h2>

      <div className="w-full max-w-md my-4 p-4 bg-gray-100 dark:bg-white/10 backdrop-blur-sm rounded-lg max-h-[50vh] overflow-y-auto">
        <h2 className="mb-2 text-md font-semibold text-gray-800 dark:text-white">
          Authwit Details
        </h2>

        {authWitnesses.map((authWitness, index) => (
          // TODO: add auth witness details
          <div className="ml-2 flex flex-col space-y-2">
            {authWitnesses.length > 1 && (
              <p className="text-sm font-normal text-gray-800 dark:text-white">
                <strong>Authwit {index + 1} </strong>
              </p>
            )}
            <div className={`${authWitnesses.length > 1 ? "ml-2" : ""} flex flex-col space-y-2`}>
              <div className="flex items-center space-x-4">
                <p className="text-sm font-normal text-gray-800 dark:text-white">
                  <strong>Caller: </strong> {shortenAddress(authWitness.caller)}
                </p>
                <CopyIconButton text={authWitness.caller} size={4} position={"right"} />
              </div>
              <div className="flex items-center space-x-4">
                <p className="text-sm font-normal text-gray-800 dark:text-white">
                  <strong>Contract: </strong> {shortenAddress(authWitness.action.to)}
                </p>
                <CopyIconButton text={authWitness.action.to} size={4} position={"right"} />
              </div>
              <p className="text-sm font-normal text-gray-800 dark:text-white">
                <strong>Selector: </strong> {authWitness.action.selector}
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
                  authWitness.action.args.map((arg, index) => {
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
                        <CopyIconButton text={authWitness.caller} size={3} position={"right"} />
                      </div>
                    )
                  })}
              </div>
            </div>
            {authWitnesses.length > 1 && index < authWitnesses.length - 1 && (
              // divider
              <div className="pt-2">
                <div className="py-2 border-t border-gray-200 dark:border-gray-200" />
              </div>
            )}
          </div>
        ))}
      </div>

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
            <Loader2 className="w-6 h-6 mr-1 animate-spin text-gray-800 dark:text-gray-200" />
            <p className="text-xl text-gray-500 dark:text-gray-400">Generating Authwit...</p>
          </div>
        )}
      </div>
    </>
  )
}
