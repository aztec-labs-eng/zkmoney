import { bestEffortSync } from "@obsidion/core/errors"
import { decodePaylinkInline } from "@obsidion/sdk"
import type { LinkView } from "./linkView"
import { paylinkIdentity } from "./paylinkIdentity"

/** How long a read that misses the escrow note waits before it reads again. */
export const NOTE_RETRY_MS = 5_000
/** How many times the reads of a link read again for a note they keep missing. */
export const NOTE_RETRIES = 12
/** How long the reads of a link retry a note they keep missing before they stop. */
export const LINK_READ_BUDGET_MS = NOTE_RETRIES * NOTE_RETRY_MS
const READ_CACHE_PREFIX = "obsidion.link-read:"

/** What a read of the escrow note says that never changes: the amount, the window, the memo and sender, the funding tx. */
type NoteRead = Pick<
  LinkView,
  "amount" | "claimableFrom" | "claimableUntil" | "memo" | "senderTag" | "txHash"
>
/** A note read with the link's token, which only the signup's marker carries. */
export type KnownRead = NoteRead & Pick<LinkView, "tokenAddress">

/** The name a link's last read is kept under: the link's identity, so no secret is stored. */
export type LinkReadKey = `obsidion.link-read:${string}`

/** Where this device keeps its last read of each link: a tab's storage, or the app's saved database. */
export interface LinkReadStash {
  get(key: LinkReadKey): string | null
  set(key: LinkReadKey, value: string): void
  remove(key: LinkReadKey): void
}

/** How a link decodes, and what this device read of it before. */
export interface LinkReads<L extends LinkView = LinkView> {
  /** The link its fragment states, as `decodeLink` gives it; throws as `decodeLink`. */
  decode(fragment: string): L
  stash: LinkReadStash
  /** What else this device read of the link before, under its own last read: a signup's marker. */
  earlier?(fragment: string): KnownRead | null
}

/** The note's fields of a read, or null for a read that holds no note. */
export function noteRead(link: Partial<LinkView>): NoteRead | null {
  if (link.claimableFrom == null) return null
  const { amount, claimableFrom, claimableUntil, memo, senderTag, txHash } = link
  return { amount, claimableFrom, claimableUntil, memo, senderTag, txHash }
}

function cacheKey(fragment: string): LinkReadKey | null {
  try {
    return `${READ_CACHE_PREFIX}${paylinkIdentity(decodePaylinkInline(fragment))}`
  } catch {
    return null
  }
}

/** This device's last read of the link, keyed by the link's identity so no secret is stored. */
function cachedRead(stash: LinkReadStash, fragment: string): NoteRead | null {
  const key = cacheKey(fragment)
  try {
    const raw = key && stash.get(key)
    return raw ? (JSON.parse(raw) as NoteRead) : null
  } catch {
    return null
  }
}

function writeRead(stash: LinkReadStash, fragment: string, read: NoteRead | null): void {
  const key = cacheKey(fragment)
  if (!key) return
  // A device without storage reads the link again on the next page.
  bestEffortSync(() => {
    const kept = read && noteRead(read)
    if (kept) stash.set(key, JSON.stringify(kept))
    else stash.remove(key)
  }, undefined)
}

/** What this device knows of the note before reading it: its own last read over `earlier`. */
export function knownRead(reads: LinkReads, fragment: string): KnownRead | null {
  const marker = reads.earlier?.(fragment) ?? null
  const cached = cachedRead(reads.stash, fragment)
  return marker || cached ? { ...marker, ...cached } : null
}

/** Whether this device holds an earlier read of the link, which {@link seededLink} shows. */
export function readBefore(reads: LinkReads, fragment: string): boolean {
  return knownRead(reads, fragment) !== null
}

/**
 * The decoded link with what this device last read of its escrow note, so a reload or the hand-off
 * to Home shows the amount and the window at once while the link is read again. Throws as `decodeLink`.
 */
export function seededLink<L extends LinkView>(reads: LinkReads<L>, fragment: string): L {
  const link = reads.decode(fragment)
  const read = knownRead(reads, fragment)
  return read ? { ...link, ...read } : link
}

/**
 * One read of the link over what was known of its note. A read that misses an unclaimed link's
 * note keeps the known note, since the note never changes; the kept note is saved for an unclaimed
 * link and dropped for a closed one. `missed`: the read did not find the note itself.
 */
export function recordRead<L extends LinkView>(
  stash: LinkReadStash,
  fragment: string,
  fresh: L,
  known: KnownRead | null,
): { link: L; known: KnownRead | null; missed: boolean } {
  const missed = fresh.status === "unclaimed" && fresh.claimableFrom == null
  const link = missed && known ? { ...fresh, ...known } : fresh
  if (link.status !== "unclaimed") {
    writeRead(stash, fragment, null)
    return { link, known, missed }
  }
  const kept = noteRead(link) ?? known
  if (kept) writeRead(stash, fragment, kept)
  return { link, known: kept, missed }
}

/**
 * Read a link's status, then keep re-reading while an unclaimed link's note is unread: the PXE
 * trails the tip, so a fresh escrow's note becomes readable only a few blocks after creation, and
 * `from_claimable` lives in that note. A read that misses the note keeps what an earlier read
 * found, since the note never changes, but reads on for what was not kept (the token, the email
 * and its commitment). `onLink` fires per read; the returned function cancels.
 */
export function watchLink<L extends LinkView>(
  reads: LinkReads<L>,
  view: (fragment: string) => Promise<L>,
  fragment: string,
  onLink: (link: L) => void,
  onError: (e: unknown) => void,
  /**
   * Runs once reads stop, so another escrow registration can safely start. `noteRead`: a read here
   * found an unclaimed link's note itself, so its token and an email link's email and commitment are
   * known, not only what this device read before.
   */
  onSettled?: (noteRead: boolean) => void,
): () => void {
  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let known = knownRead(reads, fragment)
  const read = (attempt: number) =>
    view(fragment)
      .then((fresh) => {
        if (cancelled) return
        const recorded = recordRead(reads.stash, fragment, fresh, known)
        known = recorded.known
        onLink(recorded.link)
        if (recorded.missed && attempt < NOTE_RETRIES) {
          timer = setTimeout(() => void read(attempt + 1), NOTE_RETRY_MS)
        } else {
          onSettled?.(!recorded.missed)
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return
        onError(e)
        onSettled?.(false)
      })
  void read(0)
  return () => {
    cancelled = true
    clearTimeout(timer)
  }
}
