import { useEffect, useState } from "react"
import { bootPriority } from "../core/services/transactions/bootPriority"

/** True while a fresh device's first balance may still be short of replayed deposits. */
export function useBalanceSyncing(): boolean {
  const [syncing, setSyncing] = useState(() => bootPriority.isBalanceSyncing())
  useEffect(() => {
    setSyncing(bootPriority.isBalanceSyncing())
    return bootPriority.onChange(() => setSyncing(bootPriority.isBalanceSyncing()))
  }, [])
  return syncing
}
