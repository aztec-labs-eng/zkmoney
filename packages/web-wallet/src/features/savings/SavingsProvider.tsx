import { useEffect, useMemo, useState, type ReactNode } from "react"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  SavingsProvider,
  isSavingsMovePending,
  needsVaultFigures,
  type SavingsSource,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useCachedRecords,
  useContractServiceContext,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { demoScenario } from "../../dev/demoFlag"
import { createSavingsSource, getSavingsTuple, markSavingsAvailable } from "./savingsGateway"
import { getSavingsMoveStore } from "./savingsMoveStore"
import { getWithdrawalStore } from "../withdraw/withdrawGateway"

/** The demo scenarios that render Savings over a fixed source. */
const DEMO_SAVINGS: ReadonlySet<string | null> = new Set(["savings", "savings-empty"])

/** How often a pending move's deposit is looked for. */
export const SAVINGS_SETTLE_INTERVAL_MS = 30_000

/**
 * Composes the Savings source once the sUSDS deployment, the wallet, the account and Main's token
 * service are up, and runs the settle pass while a move is pending. Without a sUSDS deployment the
 * source is null and every Savings surface stays hidden.
 */
export function WebSavingsProvider({ children }: { children: ReactNode }) {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const [savings, setSavings] = useState<OxideEnvTuple | null>(null)
  // Demo mode has no wallet; its Savings scenario renders over a fixed source.
  const [demo, setDemo] = useState<SavingsSource | null>(null)
  useEffect(() => {
    if (!import.meta.env.DEV || !DEMO_SAVINGS.has(demoScenario())) return
    void import("../../dev/demoSavings").then((m) => {
      setDemo(m.demoSavingsSource())
      markSavingsAvailable(true)
    })
  }, [])
  useEffect(() => {
    if (import.meta.env.DEV && demoScenario() !== null) return
    let cancelled = false
    getSavingsTuple(getConfig()).then(
      (tuple) => !cancelled && setSavings(tuple ?? null),
      (err) => console.warn("[savings] the sUSDS deployment could not be read:", err),
    )
    return () => {
      cancelled = true
    }
  }, [])
  const source = useMemo(
    () =>
      savings && obsidionWallet && obsidionAccount && tokenService && contractService
        ? createSavingsSource(
            { wallet: obsidionWallet, account: obsidionAccount, contractService, tokenService },
            savings,
          )
        : null,
    [savings, obsidionWallet, obsidionAccount, tokenService, contractService],
  )
  const { records } = useCachedRecords(useMemo(getSavingsMoveStore, []))
  const { records: burns } = useCachedRecords(useMemo(getWithdrawalStore, []))
  // Burns with Sky meta the store does not know: a rescan rebuilt them, and the pass adopts them.
  const unadopted = burns.filter(
    (burn) =>
      burn.skyMove &&
      burn.phase !== "failed" &&
      !records.some((move) => move.withdrawalLocalId === burn.localId),
  ).length
  const pending =
    unadopted > 0 || records.some((move) => isSavingsMovePending(move) || needsVaultFigures(move))
  useEffect(() => {
    if (!source) return
    const pass = () =>
      void source.settle().catch((err) => console.warn("[savings] settle pass failed:", err))
    pass()
    if (!pending) return
    const timer = setInterval(pass, SAVINGS_SETTLE_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [source, pending, unadopted])
  return <SavingsProvider source={demo ?? source}>{children}</SavingsProvider>
}
