import { Loader2 } from "lucide-react"
import { Transaction } from "@obsidion/front-core"
import { TransactionItem } from "./TransactionItem"

type TransactionListProps = {
  transactions: Transaction[]
  currentPage: number
  setCurrentPage: (page: number) => void
  totalPages: number
  transactionsLoading: boolean
  selectedTransaction: Transaction | null
  setSelectedTransaction: (tx: Transaction | null) => void
  handleRegeneratePaylinkClick: (tx: Transaction) => void
  handleRefundPaymentClick: (tx: Transaction) => void
  handleCopyPaylink: (link: string) => void
  canRegeneratePaylink: (tx: Transaction) => boolean
}

export function TransactionList({
  transactions,
  transactionsLoading,
  selectedTransaction,
  setSelectedTransaction,
  handleRegeneratePaylinkClick,
  handleRefundPaymentClick,
  handleCopyPaylink,
  canRegeneratePaylink,
}: TransactionListProps) {
  return (
    <div className="space-y-4 border-t border-gray-200 dark:border-gray-700 pt-3">
      {transactions.map((tx, index) => (
        <TransactionItem
          key={index}
          tx={tx}
          selectedTransaction={selectedTransaction}
          setSelectedTransaction={setSelectedTransaction}
          handleRegeneratePaylinkClick={handleRegeneratePaylinkClick}
          handleRefundPaymentClick={handleRefundPaymentClick}
          handleCopyPaylink={handleCopyPaylink}
          canRegeneratePaylink={canRegeneratePaylink}
        />
      ))}

      {transactions.length === 0 && (
        <div className="py-5 items-center text-center space-y-4">
          {transactionsLoading ? (
            <>
              <h2 className="text-gray-800 dark:text-gray-200">Loading transactions...</h2>
              <Loader2 className="w-5 h-5 animate-spin mx-auto text-gray-800 dark:text-gray-200" />
            </>
          ) : (
            <>
              <h2 className="text-gray-800 dark:text-gray-200">No transactions found</h2>
            </>
          )}
        </div>
      )}
    </div>
  )
}
