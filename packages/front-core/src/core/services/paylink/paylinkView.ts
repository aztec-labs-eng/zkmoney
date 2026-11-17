import { decodePaylinkInline } from "@obsidion/sdk"
import type { QueryEntry, QueryFactory } from "../../../engine/query"
import { withExpiry } from "./claimWindow"
import {
  NOTE_RETRIES,
  NOTE_RETRY_MS,
  knownRead,
  recordRead,
  type LinkReadStash,
} from "./linkStatus"
import {
  decodeLink,
  EmailPaylinkUnsupportedError,
  type LinkPageFacts,
  type LinkView,
} from "./linkView"
import { paylinkIdentity } from "./paylinkIdentity"

/**
 * What the link view shows of a fragment: `malformed` when it does not decode, `refused` for an
 * email-locked link while those are off, else the link read from chain at `chainNow`, expired by
 * then when its window has closed. `noteRead`: this read found the escrow note itself, rather than
 * keeping what an earlier read found. `attempt`: the reads of the note before this one.
 */
export type PaylinkView =
  | { status: "malformed" | "refused" }
  | (LinkView & { chainNow: number; noteRead: boolean; attempt: number })

export interface PaylinkViewDeps {
  facts: LinkPageFacts
  /** Where this device keeps its last read of each link. */
  stash: LinkReadStash
  /** The link read from chain now: `viewLink` over the page's wallet and contracts. */
  view(fragment: string, signal: AbortSignal): Promise<LinkView>
  /** The chain tip's seconds, which the link's window closes by. */
  chainSeconds(signal: AbortSignal): Promise<number>
}

/** A fragment named by its link's identity, so the Query's entry names and logs never hold the secret. */
interface LinkKey {
  fragment: string
  toString(): string
}

function linkKey(fragment: string): LinkKey {
  try {
    const id = paylinkIdentity(decodePaylinkInline(fragment))
    return { fragment, toString: () => id }
  } catch {
    // Every fragment that does not decode reads the same: malformed.
    return { fragment, toString: () => "malformed" }
  }
}

/** A view the reads of its note are done with: a closed link, its note found, or the retries spent. */
function settled(view: PaylinkView): boolean {
  if (!("noteRead" in view)) return true
  return view.status !== "unclaimed" || view.noteRead || view.attempt >= NOTE_RETRIES
}

/**
 * A link's view per fragment. While subscribed it reads again every {@link NOTE_RETRY_MS} until
 * the escrow note appears, at most {@link NOTE_RETRIES} times more: the PXE trails the tip, so a
 * fresh escrow's note becomes readable only a few blocks after creation. A read that misses the
 * note keeps what an earlier one found. Once settled the view holds still, and `refresh()` reads
 * it again, as a claim or the closing window may have changed it.
 */
export function paylinkView(
  query: QueryFactory,
  deps: PaylinkViewDeps,
): (fragment: string) => QueryEntry<PaylinkView> {
  const reads = {
    decode: (fragment: string) => decodeLink(deps.facts, fragment),
    stash: deps.stash,
  }
  const entry: (key: LinkKey) => QueryEntry<PaylinkView> = query<[LinkKey], PaylinkView>(
    "paylinkView",
    {
      async load(key, signal): Promise<PaylinkView> {
        try {
          reads.decode(key.fragment)
        } catch (e) {
          return { status: e instanceof EmailPaylinkUnsupportedError ? "refused" : "malformed" }
        }
        const held = entry(key).get()
        const prior = held.status === "ready" && "noteRead" in held.value ? held.value : undefined
        const [fresh, chainNow] = await Promise.all([
          deps.view(key.fragment, signal),
          deps.chainSeconds(signal),
        ])
        const { link, missed } = recordRead(
          deps.stash,
          key.fragment,
          fresh,
          knownRead(reads, key.fragment),
        )
        return {
          ...withExpiry(link, chainNow),
          chainNow,
          noteRead: !missed,
          attempt: prior ? prior.attempt + 1 : 0,
        }
      },
      poll: NOTE_RETRY_MS,
      final: settled,
    },
  )
  return (fragment) => entry(linkKey(fragment))
}
