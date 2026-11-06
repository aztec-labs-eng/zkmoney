import { useEffect, type ReactNode } from "react"
import {
  SavingsProvider,
  isSavingsMovePending,
  needsVaultFigures,
  useAfter,
  useResource,
  useStore,
  type After,
} from "@obsidion/front-core"
import { useSession } from "../../../session/session"

/** How often a pending move's deposit is looked for. */
const SAVINGS_SETTLE_INTERVAL_MS = 30_000

/** The Savings token and its position. */
const LOOKUP_AFTER: After = { firstBalance: true }

/**
 * Hands the session's Savings to the screens after the first balance, and runs the settle pass
 * while a move is pending. Without a sUSDS deployment the source is null and every Savings surface
 * stays hidden.
 */
export function WebSavingsProvider({ children }: { children: ReactNode }) {
  const {
    milestones,
    withdrawals,
    balances,
    savings,
    savingsMoves,
    savingsPrice,
    tasks,
    wake,
    page,
  } = useSession()
  const { pace } = page
  const ready = useAfter(milestones, LOOKUP_AFTER)
  const built = useResource(savings)
  const source = ready && built ? built : null
  const { records } = useStore(savingsMoves.view)
  const { records: burns, hydrated: burnsLoaded } = useStore(withdrawals.list)
  // Burns with Sky meta the store does not know: a rescan rebuilt them, and the pass adopts them.
  const unadopted = burns.filter(
    (burn) =>
      burn.skyMove &&
      burn.phase !== "failed" &&
      !records.some((move) => move.withdrawalLocalId === burn.localId),
  ).length
  // A failed burn funded nothing; the pass leaves its move alone, so it does not keep the poll alive.
  const failed = new Set(
    burns.filter((burn) => burn.phase === "failed").map((burn) => burn.localId),
  )
  // Until the burns load, an unadopted one may be among them: the poll stays alive.
  const pending =
    !burnsLoaded ||
    unadopted > 0 ||
    records.some(
      (move) =>
        !failed.has(move.withdrawalLocalId) &&
        (isSavingsMovePending(move) || needsVaultFigures(move)),
    )
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (!source) return
    const pass = () =>
      source.settle().catch((err) => console.warn("[savings] settle pass failed:", err))
    void pass()
    if (!pending) return
    return pace.every(SAVINGS_SETTLE_INTERVAL_MS, pass) // slice-check-ignore: ZKM-1629
  }, [source, pending, unadopted, pace])
  return (
    <SavingsProvider
      source={source}
      balances={balances.records}
      price={savingsPrice}
      refresh={async () => {
        if (tasks.savingsPrice) await wake(tasks.savingsPrice)
      }}
    >
      {children}
    </SavingsProvider>
  )
}
