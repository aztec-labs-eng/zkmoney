import React, { createContext, useContext, ReactNode } from "react"
import { TransactionQueueManager } from "../backend/services/TransactionQueueManager"

interface TransactionQueueContextType {
  transactionQueueService: TransactionQueueManager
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
  transactionQueueService: TransactionQueueManager
}

export function TransactionQueueProvider({
  children,
  transactionQueueService,
}: TransactionQueueProviderProps) {
  return (
    <TransactionQueueContext.Provider value={{ transactionQueueService }}>
      {children}
    </TransactionQueueContext.Provider>
  )
}
