/**
 * Receive catch-up registry.
 *
 * Off-chain incoming state is ingested by background loops that only advance while the app is
 * foregrounded (and at bootstrap), such as the `XmtpInboxReceiverDriver` (payment-request +
 * connect-back messages). Each loop's mount registers its manual trigger here; the
 * pull-to-refresh handler calls `runReceiveCatchUp()` before `loadAssets` (which ticks the
 * `WalletSyncCoordinator`: chain-native transfers plus the balance), giving the gesture the same
 * effect as foregrounding the app.
 *
 * Triggers run **sequentially** in ascending `order`, never overlapping each other or the
 * subsequent chain tick: each drives PXE simulations, and concurrent PXE simulations corrupt
 * JSON-RPC responses (see the loading-gate note in `app/(tabs)/index.tsx`). Registration happens
 * from independent async mounts, so the explicit `order` makes the sequence deterministic. A
 * throwing trigger is caught and logged so one failing loop never blocks the others.
 */

import { logger } from "@/utils/logger"

export type ReceiveCatchUp = () => Promise<void>

interface CatchUpEntry {
  fn: ReceiveCatchUp
  order: number
}

const entries = new Set<CatchUpEntry>()

/**
 * Register a catch-up trigger. Lower `order` runs first (driver: 0, hint
 * poller: 1). Returns an unregister function for the caller to invoke on
 * unmount. The returned closure deletes the exact entry it created, so
 * remounts that register a fresh closure never collide.
 */
export function registerReceiveCatchUp(fn: ReceiveCatchUp, order = 0): () => void {
  const entry: CatchUpEntry = { fn, order }
  entries.add(entry)
  return () => {
    entries.delete(entry)
  }
}

/**
 * Run every registered trigger sequentially in ascending `order`. Never
 * rejects — a throwing trigger is caught and logged so the caller can always
 * proceed to read balances afterward.
 */
export async function runReceiveCatchUp(): Promise<void> {
  const ordered = [...entries].sort((a, b) => a.order - b.order)
  for (const { fn } of ordered) {
    try {
      await fn()
    } catch (err) {
      logger.warn("[receiveCatchUp] trigger failed:", err)
    }
  }
}
