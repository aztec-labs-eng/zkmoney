/**
 * The account's published request links as the chain holds them. Each is one LinkLocator record under
 * a key the master secret derives from the link's index, so a new device reads them back by counting
 * up from 0.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { findLinksPayloads, LinkKind, type ContractClasses, type LinkKey } from "@obsidion/sdk"
import type { Database, Write } from "../store/database"

/** A request link's place in the account's count, and the key it is published under. */
export interface IndexedLinkKey {
  index: number
  key: LinkKey
}

/**
 * Indexes read per request, and how many empty ones in a row end the count: a publish that failed
 * and was never tried again leaves its index empty.
 */
export const REQUEST_LINK_WINDOW = 32

/** Requests one scan makes at most. */
const MAX_WINDOWS = 4

export interface RequestLinkScan {
  /** The published links, by index, each with the payload its link opens. */
  found: (IndexedLinkKey & { bytes: Uint8Array })[]
  /** The free indexes past the last one published; empty when the budget ran out before the end. */
  free: IndexedLinkKey[]
}

/** Counts up from index `from` until `REQUEST_LINK_WINDOW` indexes in a row hold no link. */
export async function scanRequestLinks(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  locator: ContractClasses,
  keyAt: (index: number) => LinkKey,
  from: number,
): Promise<RequestLinkScan> {
  const found: RequestLinkScan["found"] = []
  let start = from
  for (let read = 0; read < MAX_WINDOWS; read++) {
    const window = Array.from({ length: REQUEST_LINK_WINDOW }, (_, i) => ({
      index: start + i,
      key: keyAt(start + i),
    }))
    const payloads = await findLinksPayloads(
      node,
      locator,
      LinkKind.Request,
      window.map(({ key }) => key.seed),
    )
    const published = window.flatMap((link, i) => {
      const first = payloads[i]![0]
      return first ? [{ ...link, bytes: first.bytes }] : []
    })
    if (published.length === 0) return { found, free: window }
    found.push(...published)
    start = published.at(-1)!.index + 1
  }
  return { found, free: [] }
}

const CURSOR = "acct/requestLinkCursor"

export interface RequestLinkCursor {
  /** The first index past every link this device has read back and saved. */
  next: number
  /** The request it saved open, which the next link found replaces. */
  open?: string
}

export const requestLinkCursor = {
  read: async (db: Pick<Database, "get">): Promise<RequestLinkCursor> =>
    JSON.parse((await db.get(CURSOR)) ?? '{"next":0}') as RequestLinkCursor,
  /** Commits with the rows it covers. */
  put: (w: Write, cursor: RequestLinkCursor): void => w.put(CURSOR, JSON.stringify(cursor)),
}
