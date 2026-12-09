import type { EscrowRead } from "@obsidion/sdk"
import { keccak256, toBytes } from "viem"
import type { Query, QueryEntry, QueryFactory } from "../runtime/query"

/** Each link's escrow note and funding meta, by the link's fragment: the **Page**'s `escrowRead`. */
export type EscrowReads = (fragment: string) => QueryEntry<EscrowRead>

/**
 * A fragment keyed by its hash. A failed load logs its entry's name, which holds the key, and the
 * fragment holds the link's claim secret.
 */
class LinkKey {
  constructor(readonly fragment: string) {}
  toString(): string {
    return keccak256(toBytes(this.fragment))
  }
}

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
  const reads: Query<[LinkKey], EscrowRead> = query("escrowRead", {
    load(link: LinkKey, signal) {
      const held = reads(link).get()
      return read(link.fragment, held.status === "ready" ? held.value : undefined, signal)
    },
    stale: 0,
  })
  return (fragment) => reads(new LinkKey(fragment))
}
