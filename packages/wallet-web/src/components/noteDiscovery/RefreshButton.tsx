import React from 'react'

interface RefreshButtonProps {
  isLoading: boolean
  onRefresh: () => void
}

export const RefreshButton: React.FC<RefreshButtonProps> = ({ isLoading, onRefresh }) => {
  return (
    <button
      onClick={onRefresh}
      disabled={isLoading}
      className={`
        px-4 py-2 rounded-lg font-medium transition-all duration-200 ease-in-out
        flex items-center gap-2 mb-6
        ${
          isLoading
            ? "bg-purple-100 dark:bg-blue-600/30 text-purple-400 dark:text-blue-300 cursor-not-allowed"
            : "text-purple-600 bg-purple-50 hover:bg-purple-100 dark:text-white dark:bg-blue-600 dark:hover:bg-blue-700"
        }
      `}
    >
      <svg
        className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`}
        xmlns="http://www.w3.org/2000/svg"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
      >
        <path 
          strokeLinecap="round" 
          strokeLinejoin="round" 
          strokeWidth={2} 
          d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" 
        />
      </svg>
      Refresh Notes
    </button>
  )
} 