import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react"
import {
  isSwapPending,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useBootReady,
  useCachedRecords,
  useContractServiceContext,
  type BridgeSwaps,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { createSwapSource, getBridgeSwaps, type SwapSource } from "./swapsGateway"
import { getSwapMoveStore } from "./swapMoveStore"

/** How often a pending swap's deposit is looked for. */
const SWAP_SETTLE_INTERVAL_MS = 30_000

const SwapsContext = createContext<SwapSource | null>(null)

/** The swap source; null where the pinned deployment lists no swaps, and every swap surface then stays hidden. */
export const useSwaps = (): SwapSource | null => useContext(SwapsContext)

/**
 * Composes the swap source once the swap feature, the wallet, the account and Main's token service are up, and runs
 * the settle pass while a swap is pending.
 */
export function WebSwapsProvider({ children }: { children: ReactNode }) {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  // Undefined until read; null where the deployment lists no swaps.
  const [swaps, setSwaps] = useState<BridgeSwaps | null>()
  useEffect(() => {
    let cancelled = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const load = () =>
      getBridgeSwaps(getConfig()).then(
        (found) => !cancelled && setSwaps(found ?? null),
        (err) => {
          console.warn("[swaps] the swap feature could not be read, retrying:", err)
          if (!cancelled) retry = setTimeout(load, SWAP_SETTLE_INTERVAL_MS)
        },
      )
    void load()
    return () => {
      cancelled = true
      clearTimeout(retry)
    }
  }, [])
  const ready = useBootReady("savings")
  const source = useMemo(
    () =>
      ready && swaps && obsidionWallet && obsidionAccount && tokenService && contractService
        ? createSwapSource(
            { wallet: obsidionWallet, account: obsidionAccount, contractService, tokenService },
            swaps,
          )
        : null,
    [ready, swaps, obsidionWallet, obsidionAccount, tokenService, contractService],
  )
  const { records } = useCachedRecords(useMemo(getSwapMoveStore, []))
  const pending = records.some(isSwapPending)
  useEffect(() => {
    if (!source) return
    const pass = () =>
      void source.settle().catch((err) => console.warn("[swaps] settle pass failed:", err))
    pass()
    if (!pending) return
    const timer = setInterval(pass, SWAP_SETTLE_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [source, pending])
  return <SwapsContext.Provider value={source}>{children}</SwapsContext.Provider>
}
