// The split link the app opened last, as the split link's sheet reads it
// (internal-docs/mobile/README.md, "Paying a split link"). The page reads the split by its link's
// seed over the boot's wallet, and places the signed-in account in it with wallet-features' split
// landing rules, the web's. The app pays a share with `send`.
import { bytesToHex, formatUnits } from "viem"
import { WalletError } from "@obsidion/core/errors"
import {
  derived,
  memoryStore,
  normalizeTag,
  type FoundSplit,
  type QueryState,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import {
  linkShare,
  payerName,
  shareAmount,
  splitPicker,
  splitSentShare,
} from "@obsidion/wallet-features/flows/splits/splitLanding"
import { splitSeed } from "@obsidion/wallet-features/flows/splits/splitLandingFlow"
import { splitLandingStep } from "@obsidion/wallet-features/flows/splits/splitLandingTransition"
import type { SplitReads } from "@obsidion/wallet-features/flows/splits/splits"
import type { SentRows } from "@obsidion/wallet-features/splits/sharePay"
import type { LinkSplit } from "../protocol"
import type { HeldLink } from "./links"

/** A split link the page holds. */
export type HeldSplit = Extract<HeldLink, { kind: "split" }>

/** The booted wallet's page, whose reads find a split by its link's seed. */
export interface SplitPage {
  splitOf: SplitReads
  splitArrivalOf: SplitReads
}

/** The signed-in account: its @tag picks its own share, and its sends tell the share it paid. */
export interface SplitAccount {
  tag?: string
  sends: ReadonlyStore<readonly SentRows[]>
}

export interface LinkSplitDeps {
  /** The split link the app opened last. */
  shown: ReadonlyStore<HeldSplit | undefined>
  /** The booted wallet's page: it reads the split before any sign-in. */
  page: ReadonlyStore<SplitPage | undefined>
  account: ReadonlyStore<SplitAccount | undefined>
}

export interface LinkSplits {
  /** The `linkSplit` Store. */
  view: ReadonlyStore<LinkSplit | undefined>
  /** Reads the shown split link `id` again, once its read failed. */
  readAgain(id: string): void
  close(): void
}

/** What the page read of the shown split link, before who is signed in places it. */
export interface SplitRead {
  held: HeldSplit
  /** The link's seed, once it decodes to a split's. */
  seed?: Uint8Array
  refused?: "unreadable"
  /** The split as its reads stand. */
  found?: QueryState<FoundSplit | null>
}

/** Sends not read yet: whether one pays a share is unknown. */
const UNREAD: readonly SentRows[] = [{ records: [], loaded: false, failed: false }]

/** The split link's sheet's view of `read`, for the account signed in, if any. */
export function linkSplitView(
  read: SplitRead,
  account: { tag?: string; sends: readonly SentRows[] } | undefined,
): LinkSplit {
  const { held, seed, refused, found } = read
  const base = { id: held.id, signedIn: !!account }
  if (refused) return { ...base, refused, reading: false }
  if (!seed || !found || found.status === "pending") return { ...base, reading: true }
  if (found.status === "failed") return { ...base, reading: false, failed: true }
  const split = found.value
  if (!split) return { ...base, reading: false, missing: true }
  // The web asks for whole cents above zero; only a hand-built split carries zero or a fraction.
  const cent = 10n ** BigInt(Math.max(split.token.decimals - 2, 0))
  if (split.shares.some((s) => s.amountAtomic <= 0n || s.amountAtomic % cent !== 0n)) {
    return { ...base, refused: "unreadable", reading: false }
  }
  const tag = account?.tag === undefined ? null : normalizeTag(account.tag)
  const mine = tag !== null && tag === split.requester.tag
  // As on the web: a signed-in payer pays only for themselves, and the requester for nobody.
  const payer =
    account && !mine
      ? { ...(tag && { payer: tag }), sent: splitSentShare(account.sends, split, seed) }
      : undefined
  const picker = splitPicker(split, payer?.payer)
  const step = payer && splitLandingStep({ step: "pick" }, split, payer)
  const pays = step?.step === "pay" ? step.share : undefined
  const handOffs = split.shares.map((_, share) => linkShare(split, seed, share))
  const requesterPin = handOffs[0]?.link.requesterPin
  return {
    ...base,
    reading: false,
    tag: split.requester.tag,
    ...(split.note && { note: split.note }),
    total: picker.total,
    people: picker.people,
    shares: split.shares.map((s, i) => {
      const name = payerName(s.payer)
      return {
        ...(name !== undefined && { name }),
        shown: shareAmount(split, s.amountAtomic),
        amount: formatUnits(s.amountAtomic, split.token.decimals),
        paid: s.state !== "owed",
        requestId: handOffs[i]!.share.id,
      }
    }),
    choices: picker.choices.map(({ share }) => share),
    paid: picker.paid,
    ...(picker.open !== undefined && { open: picker.open }),
    ...(picker.places && { places: picker.places.map(({ share }) => share) }),
    ...(picker.own && { own: true as const }),
    ...(pays !== undefined && pays !== payer?.sent && { taken: pays }),
    ...(pays !== undefined && pays === payer?.sent && { sent: pays }),
    ...(step?.step === "pick" && step.checking && { checking: true as const }),
    ...(split.cancelled && { cancelled: true as const }),
    ...(picker.settled && !split.cancelled && { settled: true as const }),
    ...(mine && { mine: true as const }),
    ...(requesterPin && { requesterPin }),
  }
}

/**
 * Reads the split link the app opened last on the page's own wallet, as the web's split link reads
 * it: every minute while the sheet shows, and every few seconds while the split is not on chain
 * yet. A sign-in reads it again, as the web's split link starts afresh with the account.
 */
export function openLinkSplits(deps: LinkSplitDeps): LinkSplits {
  const read = memoryStore<SplitRead | undefined>(undefined)
  /** The signed-in account's sends, followed while a split link shows. */
  const sends = memoryStore<readonly SentRows[]>(UNREAD)
  const view = derived(
    [read, deps.account, sends],
    (r, account, rows) =>
      r && linkSplitView(r, account && { ...(account.tag && { tag: account.tag }), sends: rows }),
  )
  let reading: { id: string; page?: SplitPage } | undefined
  let stop = () => {}
  let refresh = () => {}
  let stopSends = () => {}

  const followSends = () => {
    stopSends()
    stopSends = () => {}
    const account = deps.account.get()
    if (!account || !reading) return sends.set(UNREAD)
    const copy = () => sends.set(account.sends.get())
    stopSends = account.sends.subscribe(copy)
    copy()
  }

  /** Reads the shown link when it or the page changes. */
  const restart = () => {
    const held = deps.shown.get()
    const page = deps.page.get()
    if (reading?.id === held?.id && reading?.page === page && !!reading === !!held) return
    stop()
    stop = refresh = () => {}
    reading = held && { id: held.id, ...(page && { page }) }
    followSends()
    if (!held) return read.set(undefined)
    const seed = splitSeed(held.fragment)
    if (!seed) return read.set({ held, refused: "unreadable" })
    read.set({ held, seed })
    if (!page) return
    const key = bytesToHex(seed)
    const minute = page.splitOf(key)
    const arrival = page.splitArrivalOf(key)
    let arriving = false
    let stopArrival: (() => void) | undefined
    const follow = () => {
      const now = minute.get()
      // Not on chain yet: a link shared before its publish landed opens once the arrival read finds
      // it.
      const unpublished = now.status === "ready" && now.value === null
      if (unpublished !== arriving) {
        // Set first: following the arrival read starts it, which calls `follow` again at once.
        arriving = unpublished
        if (unpublished) {
          const off = arrival.subscribe(follow)
          if (arriving) stopArrival = off
          else off()
        } else {
          stopArrival?.()
          stopArrival = undefined
        }
      }
      const landed = arrival.get()
      const found = unpublished && landed.status === "ready" && landed.value ? landed : now
      if (read.get()?.held.id === held.id) read.set({ held, seed, found })
    }
    const stopMinute = minute.subscribe(follow)
    follow()
    refresh = () => minute.refresh()
    stop = () => {
      stopMinute()
      stopArrival?.()
      stopArrival = undefined
      arriving = false
    }
  }
  let signedIn = !!deps.account.get()
  const stops = [
    ...[deps.shown, deps.page].map((store) => store.subscribe(restart)),
    deps.account.subscribe(() => {
      const was = signedIn
      signedIn = !!deps.account.get()
      followSends()
      if (signedIn && !was) refresh()
    }),
  ]
  restart()

  return {
    view,
    readAgain(id) {
      if (read.get()?.held.id !== id)
        throw new WalletError("invariant", "the page shows no split link by that id")
      refresh()
    },
    close() {
      stop()
      stopSends()
      for (const off of stops) off()
    },
  }
}
