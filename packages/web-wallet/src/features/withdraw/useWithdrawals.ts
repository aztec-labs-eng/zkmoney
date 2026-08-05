import { useCallback, useEffect, useState } from "react"
import { useAztecContext } from "@obsidion/front-core"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { ensureWithdrawalTracker, getWithdrawalStore } from "./withdrawGateway"
import { reportWithdrawFunnel } from "./withdrawFunnel"

export interface WithdrawalsState {
  records: WithdrawalRecord[]
  /** Post-mine "Check again": kick an immediate re-poll for one record. */
  checkAgain: (l2TxHash: string) => Promise<void>
}

/**
 * Live view over the persisted withdrawal records + the tracker lifecycle:
 * mounting anywhere (home, activity) arms the chain watcher so records left
 * in-flight by a closed tab resume advancing as soon as a wallet exists.
 */
export function useWithdrawals(): WithdrawalsState {
  const { obsidionWallet } = useAztecContext()
  const store = getWithdrawalStore()
  const [records, setRecords] = useState<WithdrawalRecord[]>(() => store.list())

  useEffect(() => {
    let cancelled = false
    void store.load().then(() => {
      if (!cancelled) setRecords(store.list())
      // Post-load, not per change alone: an L1 leg that completed while no tab was open is
      // reported here from the record's own timestamps.
      reportWithdrawFunnel(store.list())
    })
    const unsubscribe = store.onListChanged(() => {
      setRecords(store.list())
      reportWithdrawFunnel(store.list())
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [store])

  useEffect(() => {
    if (!obsidionWallet) return
    ensureWithdrawalTracker(obsidionWallet).catch((err) => {
      console.warn("[useWithdrawals] tracker boot failed (will retry on next mount):", err)
    })
  }, [obsidionWallet])

  const checkAgain = useCallback(
    async (l2TxHash: string) => {
      if (!obsidionWallet) return
      const tracker = await ensureWithdrawalTracker(obsidionWallet)
      await tracker?.retry(l2TxHash)
    },
    [obsidionWallet],
  )

  return { records, checkAgain }
}
