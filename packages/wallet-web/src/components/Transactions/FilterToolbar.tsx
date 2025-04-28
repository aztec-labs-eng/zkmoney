import { Filter, ChevronLeft, ChevronRight, RefreshCcw, Loader2 } from "lucide-react"

type FilterToolbarProps = {
  filter: string
  setFilter: (filter: string) => void
  currentPage: number
  totalPages: number
  goToNextPage: () => void
  goToPrevPage: () => void
  refreshTransactions: () => void
  transactionsLoading: boolean
}

export function FilterToolbar({
  filter,
  setFilter,
  currentPage,
  totalPages,
  goToNextPage,
  goToPrevPage,
  refreshTransactions,
  transactionsLoading
}: FilterToolbarProps) {
  return (
    <div className="flex items-end justify-between mb-4">
      <div className="flex items-center space-x-2">
        <div className="relative group">
          <div className="flex items-center h-7 px-2 bg-gray-100 dark:bg-gray-800 rounded-md cursor-pointer">
            <Filter className="w-3.5 h-3.5 text-gray-600 dark:text-gray-400 mr-1" />
            <select
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="text-xs appearance-none bg-transparent text-gray-700 dark:text-gray-300 pr-6 cursor-pointer focus:outline-none"
            >
              <option value="all">All Transactions</option>
              <option value="token">Token Transfers</option>
              <option value="email-payment">Email Payments</option>
              <option value="email-registry">Email Registry</option>
              <option value="zkid-registry">ZKID Registry</option>
              <option value="account">Account Operations</option>
              <option value="contract">Contract Interactions</option>
            </select>
            <ChevronRight className="w-3.5 h-3.5 absolute right-1 top-1/2 -translate-y-1/2 transform rotate-90 text-gray-500 dark:text-gray-400 pointer-events-none" />
          </div>
          <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
            Filter transactions
          </span>
        </div>
      </div>
      <div className="flex items-center space-x-2">
        <div className="flex items-center space-x-2 bg-gray-100 dark:bg-gray-800 rounded-md h-7">
          <button
            onClick={goToPrevPage}
            disabled={currentPage === 1}
            className="px-1.5 h-full text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-xs text-gray-700 dark:text-gray-300">
            Page {currentPage} of {totalPages || 1}
          </span>
          <button
            onClick={goToNextPage}
            disabled={currentPage === totalPages || totalPages === 0}
            className="px-1.5 h-full text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
        <div className="group relative">
          <button
            onClick={refreshTransactions}
            className="px-3 py-1 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/50 rounded-md hover:bg-blue-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap h-7"
          >
            {transactionsLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <RefreshCcw className="w-4 h-4" />
            )}
          </button>
          <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
            Refresh
          </span>
        </div>
      </div>
    </div>
  )
} 