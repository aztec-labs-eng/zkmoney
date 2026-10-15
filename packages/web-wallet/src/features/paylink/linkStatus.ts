import { formatUnits } from "viem"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { getConfig } from "../../config/env"
import { peekTicketSignup } from "./claimStash"
import { linkIdentity } from "./linkIdentity"
import { decodeLink, viewLink, type ViewLinkDeps } from "./sponsoredPaylink"
import type { PaymentLink } from "./types"

const NOTE_RETRY_MS = 5_000
const NOTE_RETRIES = 12
const READ_CACHE_PREFIX = "obsidion.link-read:"

/** What a read of the escrow note says that never changes: the amount, the window, the memo, the funding tx. */
type NoteRead = Pick<PaymentLink, "amount" | "claimableFrom" | "claimableUntil" | "memo" | "txHash">

function noteRead(link: Partial<PaymentLink>): NoteRead | null {
  if (link.claimableFrom == null) return null
  const { amount, claimableFrom, claimableUntil, memo, txHash } = link
  return { amount, claimableFrom, claimableUntil, memo, txHash }
}

function cacheKey(fragment: string): string | null {
  try {
    return READ_CACHE_PREFIX + linkIdentity(fragment)
  } catch {
    return null
  }
}

/** This tab's last read of the link, keyed by the link's identity so no secret is stored. */
function cachedRead(fragment: string): NoteRead | null {
  const key = cacheKey(fragment)
  try {
    const raw = key && sessionStorage.getItem(key)
    return raw ? (JSON.parse(raw) as NoteRead) : null
  } catch {
    return null
  }
}

function writeRead(fragment: string, read: NoteRead | null): void {
  const key = cacheKey(fragment)
  if (!key) return
  try {
    if (read) sessionStorage.setItem(key, JSON.stringify(read))
    else sessionStorage.removeItem(key)
  } catch {
    // A tab without storage reads the link again on the next page.
  }
}

/** What the visitor page read before a ticket signup, off its marker. */
function markerRead(fragment: string): NoteRead | null {
  const marker = peekTicketSignup()
  if (!marker || marker.fragment !== fragment) return null
  return noteRead({
    amount:
      marker.amount === undefined
        ? undefined
        : formatUnits(BigInt(marker.amount), tokenDecimalsForNetwork(getConfig().network)),
    claimableFrom: marker.claimableFrom,
    claimableUntil: marker.claimableUntil,
    memo: marker.memo,
    txHash: marker.txHash,
  })
}

/**
 * The decoded link with what this tab last read of its escrow note, so a reload or the hand-off to
 * Home shows the amount and the window at once while the link is read again. Throws as `decodeLink`.
 */
export function seededLink(fragment: string): PaymentLink {
  const link = decodeLink(fragment)
  const read = cachedRead(fragment) ?? markerRead(fragment)
  return read ? { ...link, ...read } : link
}

/**
 * Read a link's status, then keep re-reading while it is unclaimed with unknown timing: the PXE
 * trails the tip, so a fresh escrow's note becomes readable only a few blocks after creation, and
 * `from_claimable` lives in that note. A read that misses the note keeps what an earlier read
 * found, since the note never changes. `onLink` fires per read; the returned function cancels.
 */
export function watchLink(
  deps: ViewLinkDeps,
  fragment: string,
  onLink: (link: PaymentLink) => void,
  onError: (e: unknown) => void,
  /** Runs once reads stop, so another escrow registration can safely start. */
  onSettled?: () => void,
): () => void {
  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let known = cachedRead(fragment) ?? markerRead(fragment)
  const read = (attempt: number) =>
    viewLink(deps, fragment)
      .then((fresh) => {
        if (cancelled) return
        const link =
          fresh.status === "unclaimed" && fresh.claimableFrom == null && known
            ? { ...fresh, ...known }
            : fresh
        if (link.status === "unclaimed") {
          known = noteRead(link) ?? known
          if (known) writeRead(fragment, known)
        } else writeRead(fragment, null)
        onLink(link)
        if (link.status === "unclaimed" && link.claimableFrom == null && attempt < NOTE_RETRIES) {
          timer = setTimeout(() => read(attempt + 1), NOTE_RETRY_MS)
        } else {
          onSettled?.()
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return
        onError(e)
        onSettled?.()
      })
  read(0)
  return () => {
    cancelled = true
    clearTimeout(timer)
  }
}
