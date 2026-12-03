import { formatUnits } from "viem"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { bestEffort, bestEffortSync } from "@obsidion/core/errors"
import {
  chainOf,
  LINK_REREAD_MS,
  latestChainSeconds,
  peekClaimStash,
  peekTicketSignup,
  type ChainSession,
  type Page,
  type PageChainCore,
  type Query,
  type QueryState,
  type Session,
  type TabStash,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { withExpiry } from "../../paylink/claimWindow"
import { linkIdentity } from "./linkIdentity"
import { decodeLink, viewLink, type LinkPage, type ViewLinkDeps } from "./sponsoredPaylink"
import type { PaymentLink } from "../../paylink/types"

const NOTE_RETRIES = 12
/** How long the reads of a link retry a note they keep missing before they stop. */
export const LINK_READ_BUDGET_MS = NOTE_RETRIES * LINK_REREAD_MS
const READ_CACHE_PREFIX = "obsidion.link-read:"

/** The page a read of a link's note keeps it on: its config and the tab's stash. */
export type StashPage = Pick<Session["page"], "config"> & {
  platform: Pick<WalletPlatform, "storage">
}

/** A link read that keeps what it read in the tab's stash. */
export type StashLinkDeps = ViewLinkDeps & { session: { page: StashPage } }

/** One read of a link's status. */
export interface LinkStatus {
  /** The link as the read found it, with what this tab knew of its note when the read missed it. */
  link: PaymentLink
  /** The read missed an unclaimed link's note, which only a read here supplies in full. */
  missed: boolean
}

/** Each link's status, read again while its reader follows it: the **Session**'s `linkStatus`. */
export type LinkStatuses = Query<[fragment: string], LinkStatus>

/**
 * The session a link's status is read in: its page's links and stash, and its wallet and
 * contracts.
 */
export type LinkStatusSession = ChainSession & {
  page: LinkPage &
    StashPage &
    Pick<Page, "escrowRead"> & { chain: Pick<PageChainCore, "resolveTag"> }
}

/** What a read of the escrow note says that never changes: the amount, the window, the memo and sender, the funding tx. */
type NoteRead = Pick<
  PaymentLink,
  "amount" | "claimableFrom" | "claimableUntil" | "memo" | "senderTag" | "txHash"
>
/** A note read with the link's token, which only the signup's marker carries. */
type KnownRead = NoteRead & Pick<PaymentLink, "tokenAddress">

function noteRead(link: Partial<PaymentLink>): NoteRead | null {
  if (link.claimableFrom == null) return null
  const { amount, claimableFrom, claimableUntil, memo, senderTag, txHash } = link
  return { amount, claimableFrom, claimableUntil, memo, senderTag, txHash }
}

function cacheKey(fragment: string): string | null {
  try {
    return `${READ_CACHE_PREFIX}${linkIdentity(fragment)}`
  } catch {
    return null
  }
}

/** This tab's last read of the link, keyed by the link's identity so no secret is stored. */
function cachedRead(stash: TabStash, fragment: string): NoteRead | null {
  const key = cacheKey(fragment)
  try {
    const raw = key && stash.get(key)
    return raw ? (JSON.parse(raw) as NoteRead) : null
  } catch {
    return null
  }
}

function writeRead(stash: TabStash, fragment: string, read: NoteRead | null): void {
  const key = cacheKey(fragment)
  if (!key) return
  // A tab without storage reads the link again on the next page.
  bestEffortSync(
    "storage.unavailable",
    () => {
      const kept = read && noteRead(read)
      if (kept) stash.set(key, JSON.stringify(kept))
      else stash.remove(key)
    },
    undefined,
  )
}

/** What the visitor page read before a ticket signup, off its marker. */
function markerRead({ config, platform }: StashPage, fragment: string): KnownRead | null {
  const marker = peekTicketSignup(platform.storage.tabStash)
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

/** What this tab knows of the note before reading it: its own last read over the signup's marker. */
function knownRead(page: StashPage, fragment: string): KnownRead | null {
  const marker = markerRead(page, fragment)
  const cached = cachedRead(page.platform.storage.tabStash, fragment)
  return marker || cached ? { ...marker, ...cached } : null
}

/** Whether this tab holds an earlier read of the link, which {@link seededLink} shows. */
export function readBefore(page: StashPage, fragment: string): boolean {
  return knownRead(page, fragment) !== null
}

/**
 * The decoded link with what this tab last read of its escrow note, so a reload or the hand-off to
 * Home shows the amount and the window at once while the link is read again. Throws as `decodeLink`.
 */
export function seededLink(page: LinkPage & StashPage, fragment: string): PaymentLink {
  const link = decodeLink(page, fragment)
  const read = knownRead(page, fragment)
  return read ? { ...link, ...read } : link
}

/**
 * A read of a link's status. A read that misses an unclaimed link's note keeps what an earlier read
 * or this tab found, since the note never changes: the PXE trails the tip, so a fresh escrow's note
 * becomes readable only a few blocks after creation, and `from_claimable` lives in that note.
 */
export async function readLinkStatus(
  session: LinkStatusSession,
  fragment: string,
  held: LinkStatus | undefined,
  signal: AbortSignal,
  view = viewLink,
): Promise<LinkStatus> {
  const fresh = await view({ session, ...(await chainOf(session, signal)) }, fragment, signal)
  const missed = fresh.status === "unclaimed" && fresh.claimableFrom == null
  if (!missed) return { link: fresh, missed }
  const earlier = held && noteRead(held.link)
  return { link: { ...fresh, ...knownRead(session.page, fragment), ...earlier }, missed }
}

/**
 * Follows a link's status from a read now: the **Session**'s `linkStatus` reads it again while an
 * unclaimed link's note is unread, for what the reads did not keep (the token), up to its budget.
 * Each read lands in this tab's stash and in `onLink`. The reads stop at a failure, at the note or
 * a closed link, or at the budget; the returned function stops them.
 */
export function watchLink(
  session: { linkStatus: LinkStatuses; page: StashPage },
  fragment: string,
  onLink: (link: PaymentLink) => void,
  onError: (e: unknown) => void,
  /**
   * Runs once reads stop, so another escrow registration can safely start. `noteRead`: a read here
   * found an unclaimed link's note itself, so its token is known, not only what this tab read
   * before.
   */
  onSettled?: (noteRead: boolean) => void,
): () => void {
  const entry = session.linkStatus(fragment)
  const stash = session.page.platform.storage.tabStash
  let reads = 0
  let off = () => {}
  const stop = () => {
    off()
    off = () => {}
  }
  const answerOf = (s: QueryState<LinkStatus>) => ({
    value: s.status === "ready" ? s.value : undefined,
    error: s.error,
  })
  /** The read and failure last handled: a notice with neither new is a read starting. */
  let handled = answerOf({ status: "pending", refreshing: false })
  const landed = () => {
    const s = entry.get()
    const answer = answerOf(s)
    if (answer.value === handled.value && answer.error === handled.error) return
    handled = answer
    if (s.status !== "ready" || s.error !== undefined) {
      stop()
      onError(s.error)
      return onSettled?.(false)
    }
    const { link, missed } = s.value
    reads++
    if (link.status !== "unclaimed") writeRead(stash, fragment, null)
    else if (noteRead(link)) writeRead(stash, fragment, link)
    onLink(link)
    if (missed && reads <= NOTE_RETRIES) return
    stop()
    onSettled?.(!missed)
  }
  entry.refresh()
  off = entry.subscribe(landed)
  return stop
}

/**
 * The stashed link, read fresh, while it can still be claimed: a signup started with one opens on
 * the link's own signup instead. Null with none stashed, a closed link, or a failed read.
 */
export async function openStashedLink(deps: StashLinkDeps): Promise<string | null> {
  const { page } = deps.session
  const fragment = peekClaimStash(page.platform.storage.tabStash)
  if (!fragment) return null
  const open = async () => {
    const [fresh, chainNow] = await Promise.all([
      viewLink(deps, fragment),
      latestChainSeconds(deps.wallet.node),
    ])
    const known = knownRead(page, fragment)
    const missed = fresh.claimableFrom == null && known
    const link = withExpiry(missed ? { ...fresh, ...known } : fresh, chainNow)
    return link.status === "unclaimed" ? fragment : null
  }
  return (await bestEffort("paylink.statusUnread", open())) ?? null
}
