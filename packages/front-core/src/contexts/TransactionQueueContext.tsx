import { createContext, useContext, ReactNode } from "react"
import { TransactionQueueManager } from "src/backend"

interface TransactionQueueContextType {
  queueManager: TransactionQueueManager
}

const TransactionQueueContext = createContext<TransactionQueueContextType | undefined>(undefined)

export function useTransactionQueueContext() {
  const context = useContext(TransactionQueueContext)
  if (!context) {
    throw new Error("useTransactionQueueContext must be used within a TransactionQueueProvider")
  }
  return context
}

interface TransactionQueueProviderProps {
  children: ReactNode
  queueManager: TransactionQueueManager
}

export function TransactionQueueProvider({
  children,
  queueManager,
}: TransactionQueueProviderProps) {
  return (
    <TransactionQueueContext.Provider value={{ queueManager }}>
      {children}
    </TransactionQueueContext.Provider>
  )
}
