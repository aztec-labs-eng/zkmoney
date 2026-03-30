import { useCallback, useEffect, useRef, useState } from "react"
import { TransactionStore, TransactionQueueManager, globalEventEmitter } from "src/backend"
import type { Transaction } from "src/types"

/**
 * Hook for transaction polling + real-time updates.
 * Extracts the duplicated pattern from HomeScreen and ActivityScreen.
 */
export function useTransactions(account: { getAddress: () => unknown } | null | undefined) {
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const isActive = useRef(true)

  const loadTransactions = useCallback(async () => {
    try {
      const txs = await TransactionStore.getTransactions()
      setTransactions(txs)
    } catch {
      setTransactions([])
    }
  }, [])

  const refresh = useCallback(() => {
    loadTransactions()
  }, [loadTransactions])

  useEffect(() => {
    if (!account) return

    isActive.current = true
    loadTransactions()

    const refreshInterval = setInterval(() => {
      if (isActive.current) {
        loadTransactions()
      }
    }, 3000)

    const handleQueueUpdate = () => {
      if (isActive.current) loadTransactions()
    }
    const handleAccountUpdate = () => {
      if (isActive.current) loadTransactions()
    }

    const queueManager = TransactionQueueManager.getInstance()
    queueManager.on("queueUpdated", handleQueueUpdate)
    globalEventEmitter.onAccountUpdated(handleAccountUpdate)

    return () => {
      isActive.current = false
      clearInterval(refreshInterval)
      queueManager.off("queueUpdated", handleQueueUpdate)
      globalEventEmitter.offAccountUpdated(handleAccountUpdate)
    }
  }, [account, loadTransactions])

  return { transactions, refresh }
}
