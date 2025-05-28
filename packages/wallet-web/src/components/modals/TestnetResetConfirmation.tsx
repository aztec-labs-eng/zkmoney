import React from "react"
import { AlertTriangle, RefreshCw } from "lucide-react"

interface TestnetResetConfirmationProps {
  isOpen: boolean
  onConfirm: () => void
  onCancel: () => void
  oldDeployerAddress?: string
  newDeployerAddress?: string
  networkName?: string
}

export function TestnetResetConfirmation({
  isOpen,
  onConfirm,
  onCancel,
  oldDeployerAddress,
  newDeployerAddress,
  networkName,
}: TestnetResetConfirmationProps) {
  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black bg-opacity-50" onClick={onCancel} />
      
      {/* Modal */}
      <div className="relative bg-white dark:bg-gray-900 rounded-lg shadow-xl max-w-md w-full mx-4 p-6 border border-gray-200 dark:border-gray-700">
        <div className="flex items-center space-x-3 mb-4">
          <div className="flex-shrink-0">
            <AlertTriangle className="h-8 w-8 text-orange-500" />
          </div>
          <div>
            <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
              New Testnet Version Detected
            </h3>
          </div>
        </div>

        <div className="mb-6">
          <p className="text-sm text-gray-600 dark:text-gray-300 mb-4">
            A new version of the {networkName || "testnet"} has been deployed. Obsidion needs to reset all local data to ensure compatibility with the new deployment.
          </p>
          
          <div className="bg-purple-50 dark:bg-blue-900/20 border border-purple-200 dark:border-blue-800 rounded-md p-3 mb-4">
            <ul className="text-sm text-purple-700 dark:text-blue-300 space-y-1">
              <li>• All accounts and balances</li>
              <li>• Transaction history</li>
              <li>• Address book contacts</li>
              <li>• Token configurations</li>
              <li>• Email registry data</li>
            </ul>
          </div>
        </div>

        <div className="flex space-x-3">
          <button
            onClick={onConfirm}
            className="flex-1 px-4 py-2 text-sm font-medium text-white bg-purple-600 dark:bg-blue-600 rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors flex items-center justify-center space-x-2 shadow-sm"
          >
            <RefreshCw className="h-4 w-4" />
            <span>Reset Now</span>
          </button>
        </div>
      </div>
    </div>
  )
} 