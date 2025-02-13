import React from 'react'
import { KernelAccountWalletWithKey } from '@obsidion/kernel'

interface HeaderProps {
  kernelAccount: KernelAccountWalletWithKey | undefined | null
  onSwitchAccount: () => void
}

export const Header: React.FC<HeaderProps> = ({ kernelAccount, onSwitchAccount }) => {
  return (
    <div className="flex justify-between items-center mb-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Assets</h1>
        {kernelAccount && (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Account: {kernelAccount.getAddress().toString().slice(0, 6)}...
            {kernelAccount.getAddress().toString().slice(-4)}
          </p>
        )}
      </div>
      <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Notes</h1>
      <div className="flex gap-2">
        <button
          onClick={onSwitchAccount}
          className="px-4 py-2 bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600 rounded-lg transition-colors"
        >
          Switch Account
        </button>
      </div>
    </div>
  )
} 