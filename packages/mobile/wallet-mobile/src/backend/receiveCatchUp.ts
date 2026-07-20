/**
 * Receive catch-up registry.
 *
 * Incoming private transfers are ingested by two background loops that only
 * advance while the app is foregrounded (and at bootstrap): the
 * `XmtpInboxReceiverDriver` (pulls + processes XMTP transfer messages; may
 * defer a receive whose tx block isn't available yet by writing a pending
 * hint) and the `PendingReceiveHintPoller` (promotes those deferred hints once
 * the block lands). Pull-to-refresh historically only re-read the balance
 * (`loadAssets` → `balance_of_private`), which can't surface a note neither
 * loop has ingested yet — so a freshly received transfer stayed invisible until
 * the next foreground/restart.
 *
 * Each loop's mount registers its manual-trigger here; the pull-to-refresh
 * handler calls `runReceiveCatchUp()` before reading balances, giving the
 * gesture the same effect as foregrounding the app.
 *
 * Two ordering properties matter:
 *   - Triggers run **sequentially**, never overlapping each other or the
 *     subsequent `loadAssets`: each drives PXE simulations (`offchain_receive`,
 *     claim verification, `balance_of_private`), and concurrent PXE simulations
 *     corrupt JSON-RPC responses (see the loading-gate note in
 *     `app/(tabs)/index.tsx`). NOTE: this only serializes the *catch-up* work
 *     and the following balance read; it does NOT pause the loops' own interval
 *     timers, which keep firing — that background-vs-foreground PXE race is a
 *     pre-existing condition this registry neither introduces nor solves.
 *   - Triggers run in ascending `order`. The driver registers at order 0 and
 *     the hint poller at order 1 so, within a single pass, the driver writes
 *     any new pending hint *before* the poller tries to promote it — otherwise
 *     a deferred-then-available receive would need two refreshes. Registration
 *     happens from independent async mounts, so source order can't be relied
 *     on; the explicit `order` makes it deterministic.
 *
 * A throwing trigger is caught and logged so one failing loop never blocks the
 * others or the balance read.
 */

import { logger } from "@obsidion/front-core"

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
