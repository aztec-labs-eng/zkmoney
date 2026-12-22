import { formatUnits } from "viem"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { bestEffort, bestEffortSync } from "@obsidion/core/errors"
import {
  LINK_REREAD_MS,
  latestChainSeconds,
  peekClaimStash,
  peekTicketSignup,
  type Chain,
  type ChainSession,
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
export const LINK_READ_BUDGET_MS = NOTE_RETRIES * LINK_REREAD_MS
const READ_CACHE_PREFIX = "obsidion.link-read:"

export type StashPage = Pick<Session["page"], "config"> & {
  platform: Pick<WalletPlatform, "storage">
}

export type StashLinkDeps = ViewLinkDeps & { session: { page: StashPage } }

export interface LinkStatus {
  link: PaymentLink
  missed: boolean
}

export type LinkStatuses = Query<[fragment: string], LinkStatus>

export type LinkStatusSession = ChainSession & {
  page: ViewLinkDeps["session"]["page"] & StashPage
}

type NoteRead = Pick<
  PaymentLink,
  "amount" | "claimableFrom" | "claimableUntil" | "memo" | "senderTag" | "txHash"
>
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

function knownRead(page: StashPage, fragment: string): KnownRead | null {
  const marker = markerRead(page, fragment)
  const cached = cachedRead(page.platform.storage.tabStash, fragment)
  return marker || cached ? { ...marker, ...cached } : null
}

export function readBefore(page: StashPage, fragment: string): boolean {
  return knownRead(page, fragment) !== null
}

export function seededLink(page: LinkPage & StashPage, fragment: string): PaymentLink {
  const link = decodeLink(page, fragment)
  const read = knownRead(page, fragment)
  return read ? { ...link, ...read } : link
}

export async function readLinkStatus(
  session: LinkStatusSession,
  chain: Chain,
  fragment: string,
  held: LinkStatus | undefined,
  signal: AbortSignal,
  view = viewLink,
): Promise<LinkStatus> {
  const fresh = await view({ session, ...chain }, fragment, signal)
  const missed = fresh.status === "unclaimed" && fresh.claimableFrom == null
  if (!missed) return { link: fresh, missed }
  const earlier = held && noteRead(held.link)
  return { link: { ...fresh, ...knownRead(session.page, fragment), ...earlier }, missed }
}

export function watchLink(
  session: { linkStatus: LinkStatuses; page: StashPage },
  fragment: string,
  onLink: (link: PaymentLink) => void,
  onError: (e: unknown) => void,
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
