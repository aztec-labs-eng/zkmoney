import {
  ChevronLeft,
  ChevronRight,
  RefreshCcw,
  Loader2,
  Clock,
  CheckCircle,
  XCircle,
} from "lucide-react"

type FilterToolbarProps = {
  mainFilter: string
  subFilter: string
  statusFilter: string
  setMainFilter: (filter: string) => void
  setSubFilter: (filter: string) => void
  setStatusFilter: (filter: string) => void
  currentPage: number
  totalPages: number
  goToNextPage: () => void
  goToPrevPage: () => void
  refreshTransactions: () => void
  transactionsLoading: boolean
}

export function FilterToolbar({
  mainFilter,
  subFilter,
  statusFilter,
  setMainFilter,
  setSubFilter,
  setStatusFilter,
  currentPage,
  totalPages,
  goToNextPage,
  goToPrevPage,
  refreshTransactions,
  transactionsLoading,
}: FilterToolbarProps) {
  // Get sub-filter options based on main filter
  const getSubFilterOptions = () => {
    if (mainFilter === "transactions") {
      return [
        { value: "all", label: "All Transactions" },
        { value: "token", label: "Token Transfers" },
        { value: "email-payment", label: "Email Payments" },
        { value: "contract", label: "Contract Interactions" },
      ]
    } else if (mainFilter === "actions") {
      return [
        { value: "all", label: "All Actions" },
        { value: "account", label: "Account Operations" },
        { value: "email-registry", label: "Email Registry" },
        { value: "zkid-registry", label: "ZKID Registry" },
      ]
    }
    return [{ value: "all", label: "All" }]
  }

  return (
    <div className="flex items-end justify-between mb-4">
      <div className="flex items-center space-x-3">
        {/* Main Category Filter */}
        <div className="relative group">
          <div className="flex items-center h-7 px-2 bg-gray-100 dark:bg-gray-700  rounded-md cursor-pointer">
            <select
              value={mainFilter}
              onChange={(e) => {
                setMainFilter(e.target.value)
                setSubFilter("all") // Reset sub-filter when main filter changes
              }}
              className="text-xs appearance-none bg-transparent text-gray-700 dark:text-gray-300 pr-6 cursor-pointer focus:outline-none"
            >
              <option value="all">All</option>
              <option value="transactions">Transactions</option>
              <option value="actions">Actions</option>
            </select>
            <ChevronRight className="w-3.5 h-3.5 absolute right-1 top-1/2 -translate-y-1/2 transform rotate-90 text-gray-500 dark:text-gray-400 pointer-events-none" />
          </div>
        </div>

        {/* Sub Filter - only show if main filter is not "all" */}
        {mainFilter !== "all" && (
          <div className="relative group">
            <div className="flex items-center h-7 px-2 bg-gray-50 dark:bg-gray-700 rounded-md cursor-pointer">
              <select
                value={subFilter}
                onChange={(e) => setSubFilter(e.target.value)}
                className="text-xs appearance-none bg-transparent text-gray-700 dark:text-gray-300 pr-6 cursor-pointer focus:outline-none"
              >
                {getSubFilterOptions().map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <ChevronRight className="w-3.5 h-3.5 absolute right-1 top-1/2 -translate-y-1/2 transform rotate-90 text-gray-500 dark:text-gray-400 pointer-events-none" />
            </div>
          </div>
        )}

        {/* Status Filter */}
        <div className="relative group">
          <div className="flex items-center h-7 px-2 bg-gray-50 dark:bg-gray-600 rounded-md cursor-pointer">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="text-xs appearance-none bg-transparent text-gray-700 dark:text-gray-300 pr-6 cursor-pointer focus:outline-none"
            >
              <option value="all">All Status</option>
              <option value="success">Successful</option>
              <option value="pending">Pending</option>
              <option value="failed">Failed</option>
            </select>
            <ChevronRight className="w-3.5 h-3.5 absolute right-1 top-1/2 -translate-y-1/2 transform rotate-90 text-gray-500 dark:text-gray-400 pointer-events-none" />
          </div>
        </div>

        {/* Status indicator badges */}
        <div className="flex items-center space-x-2">
          {statusFilter === "success" && (
            <div className="flex items-center space-x-1 px-2 py-1 bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300 rounded-md text-xs font-medium">
              <CheckCircle className="w-3 h-3" />
              <span>Successful</span>
            </div>
          )}
          {statusFilter === "pending" && (
            <div className="flex items-center space-x-1 px-2 py-1 bg-yellow-100 dark:bg-yellow-900/30 text-yellow-800 dark:text-yellow-300 rounded-md text-xs font-medium">
              <Clock className="w-3 h-3" />
              <span>Pending</span>
            </div>
          )}

          {statusFilter === "failed" && (
            <div className="flex items-center space-x-1 px-2 py-1 bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-300 rounded-md text-xs font-medium">
              <XCircle className="w-3 h-3" />
              <span>Failed</span>
            </div>
          )}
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
