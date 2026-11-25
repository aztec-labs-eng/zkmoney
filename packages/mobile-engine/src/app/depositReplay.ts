// The account's deposit replay, and the balance it calls complete.
import { WalletError } from "@obsidion/core/errors"
import {
  memoryStore,
  task,
  within,
  type BalanceEntry,
  type Backoff,
} from "@obsidion/front-core/headless"
import type { EngineBalance } from "../protocol"

/** How a pass over an account's deposits ended. */
export type DepositPass =
  /** The PXE holds every deposit the chain holds for the account. */
  | "stored"
  /** A swept deposit has not reached L2, so a later pass stores it. */
  | "settling"
  /** A part of the pass failed or gave up. */
  | "short"

/** A deposit takes minutes to settle on L2, so a pass a minute finds it soon enough. */
const DEPOSITS_MS = 60_000
/** While a swept deposit is on its way to L2, which takes a few blocks. */
const SETTLING_MS = 15_000
const DEPOSITS_BACKOFF: Backoff = { baseMs: 12_000, maxMs: 300_000 }

/**
 * Stores the deposits the chain holds for the account, a pass a minute, and says from when a
 * balance read holds every one of them: undefined while the last pass fell short or left a swept
 * deposit on its way to L2.
 */
export function depositReplay(deps: {
  now: () => number
  /** Stores the deposits the chain holds for the account. It awaits `reread` once it stored one. */
  replay(signal: AbortSignal, reread: () => Promise<void>): Promise<DepositPass>
  /** Reads the balance again; settles once the read lands, or at once while the page is hidden. */
  refreshBalance(): Promise<void>
  /** Hears a pass that stored or found every deposit. */
  replayed(): void
}) {
  const completeSince = memoryStore<number | undefined>(undefined)
  let since = deps.now()
  const replay = task("deposits", {
    needs: {},
    every: DEPOSITS_MS,
    backoff: DEPOSITS_BACKOFF,
    async run({ signal }) {
      const reread = async () => {
        // A read before this deposit was stored misses it.
        completeSince.set(undefined)
        since = deps.now()
        await deps.refreshBalance()
      }
      let pass: DepositPass = "short"
      try {
        pass = await within(deps.replay(signal, reread), "deposits", { signal })
      } finally {
        completeSince.set(pass === "stored" ? since : undefined)
      }
      if (pass === "short") throw new WalletError("scan.incomplete")
      deps.replayed()
      if (pass === "settling") return { nextMs: SETTLING_MS }
    },
  })
  return { task: replay, completeSince: completeSince.readonly }
}

/**
 * Main's stored read as the app shows it: complete once read after the last deposit stored. A read
 * stamped in the same millisecond may have started before it.
 */
export function shownBalance(
  read: BalanceEntry | undefined,
  since: number | undefined,
  token: { symbol: string; decimals: number },
): EngineBalance | undefined {
  if (!read) return undefined
  return {
    atomic: read.atomic.toString(),
    ...token,
    complete: since !== undefined && (read.readAt ?? 0) > since,
  }
}
