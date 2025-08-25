import { useEffect, useState } from "react"
import { AlertTriangle, RefreshCw } from "lucide-react"
import { DEFAULT_TESTNET_NODE_URL, NetworkStorage } from "@obsidion/front-core"

interface TestnetResetConfirmationProps {
  isOpen: boolean
  onConfirm: () => Promise<void>
  onCancel: () => void
  networkName?: string
  resetMessage?: string
  resetType?: "minor" | "patch" | null
}

export function TestnetResetConfirmation({
  isOpen,
  onConfirm,
  onCancel,
  networkName,
  resetMessage,
  resetType,
}: TestnetResetConfirmationProps) {
  const [isStateWipe, setIsStateWipe] = useState(false)

  const isMinorReset = resetType === "minor"
  const isPatchReset = resetType === "patch"

  useEffect(() => {
    if (!isOpen) return

    const checkStateWipe = async () => {
      try {
        const storedNetwork = (await NetworkStorage.get().getAllNetworkConfigs())["testnet"]
        const currentNetworkId = await NetworkStorage.get().getNetworkId(DEFAULT_TESTNET_NODE_URL)
        console.log("storedNetwork", storedNetwork.id)
        console.log("currentNetworkId", currentNetworkId)

        if (storedNetwork.id !== currentNetworkId) {
          setIsStateWipe(true)
        }
      } catch (error) {
        console.error("Error checking state wipe:", error)
      }
    }
    checkStateWipe()
  }, [isOpen])

  const getTitle = () => {
    if (isMinorReset) return "Major Testnet Update Detected"
    if (isPatchReset) return "Contract Updates Detected"
    return "New Testnet Version Detected"
  }

  const getDescription = () => {
    if (isMinorReset) {
      return `${
        isStateWipe ? "Testnet state has changed." : "Breaking changes have been detected."
      } Obsidion needs to reset all local data to ensure compatibility with the new deployment.`
    }
    if (isPatchReset) {
      return `Some contracts on the ${
        networkName || "testnet"
      } have been updated. Obsidion needs to reset affected data to ensure compatibility.`
    }
    return (
      resetMessage ||
      `A new version of the ${
        networkName || "testnet"
      } has been deployed. Obsidion needs to reset all local data to ensure compatibility with the new deployment.`
    )
  }

  const getResetItems = () => {
    if (isMinorReset) {
      return [
        "• All accounts and balances",
        "• Transaction history",
        "• Address book contacts",
        "• Token configurations",
        "• Email registry data",
        "• Identity registry data",
        "• All local settings and cache",
        "• All PXE data",
      ]
    }
    if (isPatchReset) {
      return [
        "• Affected contract data",
        "• Related transaction history",
        "• Associated balances",
        "• Contract-specific configurations",
      ]
    }
    return [
      "• All accounts and balances",
      "• Transaction history",
      "• Address book contacts",
      "• Token configurations",
      "• Email registry data",
    ]
  }

  if (!isOpen) {
    return null
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black bg-opacity-50" onClick={onCancel} />

      {/* Modal */}
      <div className="relative bg-white dark:bg-gray-900 rounded-lg shadow-xl max-w-md w-full mx-4 p-6 border border-gray-200 dark:border-gray-700">
        <div className="flex items-center space-x-3 mb-4">
          <div className="flex-shrink-0">
            <AlertTriangle
              className={`h-8 w-8 ${isMinorReset ? "text-red-500" : "text-orange-500"}`}
            />
          </div>
          <div>
            <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">{getTitle()}</h3>
          </div>
        </div>

        <div className="mb-6">
          <p className="text-sm text-gray-600 dark:text-gray-300 mb-4">{getDescription()}</p>

          <div
            className={`${
              isMinorReset
                ? "bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800"
                : "bg-purple-50 dark:bg-blue-900/20 border-purple-200 dark:border-blue-800"
            } border rounded-md p-3 mb-4`}
          >
            <p
              className={`text-sm font-medium mb-2 ${
                isMinorReset
                  ? "text-red-800 dark:text-red-300"
                  : "text-purple-800 dark:text-blue-300"
              }`}
            >
              {isMinorReset
                ? "Complete Reset - The following will be cleared:"
                : "Partial Reset - The following may be affected:"}
            </p>
            <ul
              className={`text-sm space-y-1 ${
                isMinorReset
                  ? "text-red-700 dark:text-red-300"
                  : "text-purple-700 dark:text-blue-300"
              }`}
            >
              {getResetItems().map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          </div>
          {!isStateWipe && (
            <p className="text-xs text-gray-600 dark:text-gray-300 mb-4">
              *You can recover your accounts by importing your passkey after reset
            </p>
          )}
        </div>

        <div className="flex space-x-3">
          <button
            onClick={onCancel}
            className="flex-1 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 rounded-md hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={async () => {
              await onConfirm()
              window.location.reload()
            }}
            className={`flex-1 px-4 py-2 text-sm font-medium text-white rounded-md transition-colors flex items-center justify-center space-x-2 shadow-sm ${
              isMinorReset
                ? "bg-red-600 dark:bg-red-600 hover:bg-red-700 dark:hover:bg-red-700"
                : "bg-purple-600 dark:bg-blue-600 hover:bg-purple-700 dark:hover:bg-blue-700"
            }`}
          >
            <RefreshCw className="h-4 w-4" />
            <span>{isMinorReset ? "Complete Reset" : "Reset Now"}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
