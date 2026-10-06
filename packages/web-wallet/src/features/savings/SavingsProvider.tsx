import { useEffect, useMemo, type ReactNode } from "react"
import {
  SavingsProvider,
  isSavingsMovePending,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useCachedRecords,
  useContractServiceContext,
} from "@obsidion/front-core"
import { createSavingsSource, savingsConfigured } from "./savingsGateway"
import { getSavingsMoveStore } from "./savingsMoveStore"

/** How often a pending move's deposit is looked for. */
export const SAVINGS_SETTLE_INTERVAL_MS = 30_000

/**
 * Composes the Savings source once the wallet, the account and Main's token service are up, and
 * runs the settle pass while a move is pending. Without a savings asset in the profile the source
 * is null and every Savings surface stays hidden.
 */
export function WebSavingsProvider({ children }: { children: ReactNode }) {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const configured = savingsConfigured()
  const source = useMemo(
    () =>
      configured && obsidionWallet && obsidionAccount && tokenService && contractService
        ? createSavingsSource({
            wallet: obsidionWallet,
            account: obsidionAccount,
            contractService,
            tokenService,
          })
        : null,
    [configured, obsidionWallet, obsidionAccount, tokenService, contractService],
  )
  const { records } = useCachedRecords(useMemo(getSavingsMoveStore, []))
  const pending = records.some(isSavingsMovePending)
  useEffect(() => {
    if (!source) return
    const pass = () =>
      void source.settle().catch((err) => console.warn("[savings] settle pass failed:", err))
    pass()
    if (!pending) return
    const timer = setInterval(pass, SAVINGS_SETTLE_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [source, pending])
  return <SavingsProvider source={source}>{children}</SavingsProvider>
}
