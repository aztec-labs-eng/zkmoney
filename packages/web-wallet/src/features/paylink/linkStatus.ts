import { formatUnits } from "viem"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  knownRead,
  noteRead,
  readBefore as readBeforeIn,
  seededLink as seededLinkIn,
  watchLink as watchLinkIn,
  withExpiry,
  type KnownRead,
  type LinkReads,
} from "@obsidion/front-core"
import { tabStash } from "../../platform/storage/tabStash"
import { latestChainSeconds } from "./chainTime"
import { peekClaimStash, peekTicketSignup } from "./claimStash"
import type { WebWalletConfig } from "../../config/env"
import { decodeLink, viewLink, type ViewLinkDeps } from "./sponsoredPaylink"
import type { PaymentLink } from "./types"

/** What the visitor page read before a ticket signup, off its marker. */
function markerRead(config: WebWalletConfig, fragment: string): KnownRead | null {
  const marker = peekTicketSignup(tabStash)
  if (!marker || marker.fragment !== fragment) return null
  const read = noteRead({
    amount:
      marker.amount === undefined
        ? undefined
        : formatUnits(BigInt(marker.amount), tokenDecimalsForNetwork(config.network)),
    claimableFrom: marker.claimableFrom,
    claimableUntil: marker.claimableUntil,
    memo: marker.memo,
    senderTag: marker.senderTag,
    txHash: marker.txHash,
  })
  return read && marker.tokenAddress ? { ...read, tokenAddress: marker.tokenAddress } : read
}

/** How this tab decodes a link and what it read of it before: its own last read over the signup's marker. */
function tabReads(config: WebWalletConfig): LinkReads<PaymentLink> {
  return {
    decode: (fragment) => decodeLink(config, fragment),
    stash: tabStash,
    earlier: (fragment) => markerRead(config, fragment),
  }
}

/** Whether this tab holds an earlier read of the link, which {@link seededLink} shows. */
export function readBefore(config: WebWalletConfig, fragment: string): boolean {
  return readBeforeIn(tabReads(config), fragment)
}

/** The decoded link with what this tab last read of its escrow note; throws as `decodeLink`. */
export function seededLink(config: WebWalletConfig, fragment: string): PaymentLink {
  return seededLinkIn(tabReads(config), fragment)
}

/** Read a link's status, and again while its note is unread; see front-core's `watchLink`. */
export function watchLink(
  deps: ViewLinkDeps,
  fragment: string,
  onLink: (link: PaymentLink) => void,
  onError: (e: unknown) => void,
  onSettled?: (noteRead: boolean) => void,
): () => void {
  return watchLinkIn(
    tabReads(deps.session.page.config),
    (read) => viewLink(deps, read),
    fragment,
    onLink,
    onError,
    onSettled,
  )
}

/**
 * The stashed link, read fresh, while it can still be claimed: a signup started with one opens on
 * the link's own signup instead. Null with none stashed, a closed link, or a failed read.
 */
export async function openStashedLink(deps: ViewLinkDeps): Promise<string | null> {
  const fragment = peekClaimStash(tabStash)
  if (!fragment) return null
  try {
    const [fresh, chainNow] = await Promise.all([
      viewLink(deps, fragment),
      latestChainSeconds(deps.wallet.node),
    ])
    const known = knownRead(tabReads(deps.session.page.config), fragment)
    const missed = fresh.claimableFrom == null && known
    const link = withExpiry(missed ? { ...fresh, ...known } : fresh, chainNow)
    return link.status === "unclaimed" ? fragment : null
  } catch {
    return null
  }
}
