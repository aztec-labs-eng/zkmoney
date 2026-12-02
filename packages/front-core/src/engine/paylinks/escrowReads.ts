import type { EscrowRead } from "@obsidion/sdk"
import type { Query, QueryFactory } from "../runtime/query"

/** Each link's escrow note and funding meta, keyed by the link's fragment: the **Page**'s `escrowRead`. */
export type EscrowReads = Query<[fragment: string], EscrowRead>

/**
 * Each link's escrow note and funding meta, read through `read` with what the last read found.
 * Every `read()` loads again, so `read` can check the funding tx is still in its block before it
 * keeps the held note and meta. A failed read is read again by the next `read()`.
 */
export function escrowReads(
  query: QueryFactory,
  read: (
    fragment: string,
    held: EscrowRead | undefined,
    signal: AbortSignal,
  ) => Promise<EscrowRead>,
): EscrowReads {
  const reads: EscrowReads = query("escrowRead", {
    load(fragment, signal) {
      const held = reads(fragment).get()
      return read(fragment, held.status === "ready" ? held.value : undefined, signal)
    },
    stale: 0,
  })
  return reads
}
