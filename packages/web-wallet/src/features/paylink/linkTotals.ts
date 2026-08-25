/**
 * Live totals for the pot and group rows on the Groups & Links page. The stored `LinkRecord`
 * carries only what was true when the link was first seen, which is why two pots look alike in a
 * list; the money is read from chain here, in the background, and swapped in as each row resolves.
 *
 * The escrow's notes are tagged per member and become readable only once a device has opened the
 * link, so an all-zero read is indistinguishable from an unsynced one. Those rows keep their
 * stored detail rather than claiming $0.00.
 */
import { useEffect, useRef, useState } from "react"
import { formatUnits } from "viem"
import type { GroupStatus, SplitLinkStatus } from "@obsidion/core/types"
import { createLiveRefresher } from "./liveRefresh"
import { groupLinkStatus } from "./groupLink"
import { splitLinkStatus } from "./splitLink"
import type { LinkRecord } from "./linkRecords"
import { usePaylinkDeps } from "./usePaylinkDeps"

/** Slower than a link's own screen: this is a list, and every row costs a chain read. */
const LIST_REFRESH_MS = 60_000

export interface LinkTotal {
  /** `unsynced` = nothing readable on this device yet, so the balance is not the whole story. */
  state: "unsynced" | "open" | "settled"
  balance: bigint
  memberCount: number
  /** What a terminal link says instead of a balance. */
  settledLabel?: string
}

/** Any read that shows money or a ledger proves this device sees the escrow's notes. */
function stateOf(balance: bigint, ledgerRows: number): LinkTotal["state"] {
  return balance > 0n || ledgerRows > 0 ? "open" : "unsynced"
}

export function potTotalOf(status: SplitLinkStatus): LinkTotal {
  const ledgerRows = status.contributions.length + status.pendingPayouts.length
  return {
    state: status.settled ? "settled" : stateOf(status.potTotal, ledgerRows),
    balance: status.potTotal,
    memberCount: status.memberCount,
    settledLabel: status.settled ? "Paid out" : undefined,
  }
}

export function groupTotalOf(status: GroupStatus): LinkTotal {
  const ledgerRows = status.contributions.length + status.payouts.length
  return {
    state: status.closed ? "settled" : stateOf(status.balance, ledgerRows),
    balance: status.balance,
    memberCount: status.memberCount,
    settledLabel: status.closed ? "Closed" : undefined,
  }
}

export function isSharedLink(record: Pick<LinkRecord, "flavor">): boolean {
  return record.flavor === "split" || record.flavor === "group"
}

/**
 * What a row says after its flavor label. A row with nothing live to say keeps the detail the
 * record was written with.
 */
export function linkRowDetail(
  record: Pick<LinkRecord, "flavor" | "detail">,
  total: LinkTotal | undefined,
  decimals: number,
): string {
  if (!isSharedLink(record) || !total) return record.detail
  const members = `${total.memberCount} members`
  if (total.state === "settled") return `${total.settledLabel} · ${members}`
  if (total.state === "unsynced") return record.detail
  return `$${formatUnits(total.balance, decimals)} · ${members}`
}

/** Survives navigation so returning to the list paints the last-known totals immediately. */
const cache = new Map<string, LinkTotal>()

/** Test seam — drops the cached totals. */
export function resetLinkTotalsForTests(): void {
  cache.clear()
}

/**
 * Live totals keyed by fragment. Never blocks the list: rows render from their stored detail and
 * swap in as reads land, and a row that fails to read keeps what it had.
 */
export function useLinkTotals(records: LinkRecord[]): Map<string, LinkTotal> {
  const deps = usePaylinkDeps()
  const shared = records.filter(isSharedLink)
  const key = shared.map((r) => `${r.flavor}:${r.fragment}`).join("|")
  const [totals, setTotals] = useState<Map<string, LinkTotal>>(() => new Map(cache))
  // Read through a ref: the reader's identity must not restart the refresher, or a caller whose
  // deps object changes per render would poll in a loop.
  const latest = useRef(deps)
  latest.current = deps
  const ready = !!deps

  useEffect(() => {
    if (!ready || shared.length === 0) return
    let cancelled = false
    const refresh = async () => {
      const reader = latest.current
      if (!reader) return
      await Promise.all(
        shared.map(async (record) => {
          try {
            cache.set(
              record.fragment,
              record.flavor === "group"
                ? groupTotalOf((await groupLinkStatus(reader, record.fragment)).status)
                : potTotalOf((await splitLinkStatus(reader, record.fragment)).status),
            )
          } catch {
            // An unreadable row keeps its stored detail; one bad fragment never blocks the rest.
          }
        }),
      )
      if (!cancelled) setTotals(new Map(cache))
    }
    const live = createLiveRefresher({
      refresh,
      intervalMs: LIST_REFRESH_MS,
      isVisible: () => document.visibilityState === "visible",
      onVisibilityChange: (listener) => {
        document.addEventListener("visibilitychange", listener)
        return () => document.removeEventListener("visibilitychange", listener)
      },
    })
    live.start()
    live.trigger()
    return () => {
      cancelled = true
      live.stop()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, key])

  return totals
}
