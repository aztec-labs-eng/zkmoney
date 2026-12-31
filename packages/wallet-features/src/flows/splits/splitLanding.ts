/** What a payer sees on a split's link: the shares still owed, who has paid, and each step's top. */
import {
  isAnyAmountRequest,
  isSplitRequest,
  splitShareRequestId,
  type FoundSplit,
  type PayDetailsRef,
  type PayMethod,
  type QueryState,
  type Split,
  type SplitPayer,
  type SplitRecord,
} from "@obsidion/front-core/headless"
import { fmt } from "../../fmt"
import requestCopy from "../../requests/RequestLandingScreen/RequestLandingScreen.copy"
import copy from "../../splits/SplitLandingScreen/SplitLandingScreen.copy"
import { shareSentIn, type SentRows } from "../../splits/sharePay"
import type { ContactPayRouteState } from "../contacts/contactPayTransition"
import { payAmount, type PayAsk } from "../requests/payMethods"
import type { Claim } from "../requests/requestLandingTransition"
import type { PayableShare, ShareLink } from "./sharePayFlow"

/**
 * A split's link as its reads stand: the split and the requester's ways it shows, or why it can't
 * show. A read that failed again keeps showing the split it last read; the ways show once read.
 */
export type SplitLink =
  | { kind: "loading" }
  | { kind: "failed"; error: unknown }
  | { kind: "missing" }
  | { kind: "ready"; split: Split; methods: readonly PayMethod[] }

export function splitLink(
  found: QueryState<FoundSplit | null>,
  methods: readonly PayMethod[],
): SplitLink {
  if (found.status === "pending") return { kind: "loading" }
  if (found.status === "failed") return { kind: "failed", error: found.error }
  if (!found.value) return { kind: "missing" }
  return { kind: "ready", split: found.value, methods }
}

/** An owed share on the list, by its payer's name or tag and its amount. */
export interface ShareChoice {
  share: number
  name: string
  amount: string
}

/** Someone on the list who has paid: the requester, by the part they kept, or a paid share. */
export interface PaidRow {
  name: string
  /** The requester's zk.money name, under the name they go by. */
  detail?: string
}

/** An open place by its amount: one to pay, or one someone paid already. */
export interface OpenPlace {
  share: number
  amount: string
  paid: boolean
}

export interface SplitPicker {
  /** Nobody owes anything: every share is paid, or the requester stopped asking. */
  settled: boolean
  /** The requester cancelled the split, so nobody can pay it. */
  cancelled: boolean
  /** The bill: every share and the requester's own part. */
  total: string
  /** Everyone splitting the bill, the requester included. */
  people: number
  /** The line under the bill: its total, how many ways, and the ask to pick. */
  caption: string
  /** The owed shares on the list. */
  choices: readonly ShareChoice[]
  /**
   * The people on the list who paid already, after the owed shares: the requester first, when they
   * kept a part of the bill, then each paid share by name.
   */
  paid: readonly PaidRow[]
  /** The open place a payer not on the list takes, when one is owed. */
  open?: number
  /**
   * The open places a payer not on the list picks from, one per amount, then each open place already
   * paid, when the open places, paid ones included, differ in amount; unset when they all ask the same.
   */
  places?: readonly OpenPlace[]
  /**
   * The open place a payer takes without being asked who they are: the list names nobody, as the
   * split names nobody or everyone it names has paid, and every open place asks the same amount.
   */
  place?: number
  /** The list offers the signed-in payer their own share alone. */
  own: boolean
  /**
   * The share Continue pays: the open place when the list names nobody, the signed-in payer's own,
   * or the payer's pick while the list still offers it.
   */
  chosen?: number
  /** Where nobody can take an open place, who to ask. */
  ask?: string
}

/** A share's name as the list shows it; none for the open place. */
export const payerName = (payer: SplitPayer): string | undefined =>
  "tag" in payer ? payer.tag : "name" in payer ? payer.name : undefined

/** A share's amount in dollars, its cents rounded up so the payer never sends short. */
export const shareAmount = (split: Pick<Split, "token">, amountAtomic: bigint): string =>
  payAmount(split.token.decimals, amountAtomic)

/** The requester on the list, paid by holding their own part; none when they kept nothing. */
function requesterRow({ requester, mineAtomic }: Split): PaidRow[] {
  if (mineAtomic === 0n) return []
  const tag = fmt(copy.requesterTag, { tag: requester.tag })
  return [requester.name ? { name: requester.name, detail: tag } : { name: tag }]
}

/**
 * The split's list as a payer picks from it, with `picked` their pick. A signed-in payer pays only
 * for themselves: where `payer`, their tag, owes a share, the list offers that share alone.
 */
export function splitPicker(split: Split, payer?: string, picked?: number): SplitPicker {
  const owed = split.cancelled
    ? []
    : split.shares.flatMap((s, share) => (s.state === "owed" ? [{ s, share }] : []))
  const own = owed.find(({ s }) => "tag" in s.payer && s.payer.tag === payer)
  const choices = (own ? [own] : owed).flatMap(({ s, share }) => {
    const name = payerName(s.payer)
    return name === undefined ? [] : [{ share, name, amount: shareAmount(split, s.amountAtomic) }]
  })
  const paid: PaidRow[] =
    own || split.cancelled
      ? []
      : [
          ...requesterRow(split),
          ...split.shares.flatMap((s) => {
            const name = s.state === "owed" ? undefined : payerName(s.payer)
            return name === undefined ? [] : [{ name }]
          }),
        ]
  const openOwed = own ? [] : owed.filter(({ s }) => "open" in s.payer)
  const open = openOwed[0]?.share
  const amounts = new Map<bigint, number>()
  for (const { s, share } of openOwed)
    if (!amounts.has(s.amountAtomic)) amounts.set(s.amountAtomic, share)
  const paidPlaces = split.shares.flatMap((s, share) =>
    s.state !== "owed" && "open" in s.payer
      ? [{ share, amount: shareAmount(split, s.amountAtomic), paid: true }]
      : [],
  )
  // Paid places count: a payer sees every amount the split asked, even with one left to take.
  const askedAmounts = new Set([
    ...amounts.keys(),
    ...split.shares.flatMap((s) =>
      s.state !== "owed" && "open" in s.payer ? [s.amountAtomic] : [],
    ),
  ])
  const places =
    amounts.size > 0 && askedAmounts.size > 1
      ? [
          ...[...amounts].map(([atomic, share]) => ({
            share,
            amount: shareAmount(split, atomic),
            paid: false,
          })),
          ...paidPlaces,
        ]
      : undefined
  const place = open !== undefined && choices.length === 0 && !places ? open : undefined
  const pickable = [...choices.map((c) => c.share), ...amounts.values()]
  const chosen = place ?? own?.share ?? pickable.find((share) => share === picked)
  const total = split.shares.reduce((sum, s) => sum + s.amountAtomic, split.mineAtomic)
  const people = split.shares.length + 1
  return {
    settled: choices.length === 0 && open === undefined,
    cancelled: split.cancelled,
    total: shareAmount(split, total),
    people,
    caption: fmt(copy.caption, { total: shareAmount(split, total), count: people }),
    choices,
    paid,
    ...(open !== undefined && { open }),
    ...(places && { places }),
    ...(place !== undefined && { place }),
    own: !!own,
    ...(chosen !== undefined && { chosen }),
    ...(open === undefined && !own && { ask: fmt(copy.askToAdd, { tag: split.requester.tag }) }),
  }
}

/** The bill's title over the list: its note, or what the link is. */
export const billTitle = (split: Split): string =>
  split.note || (isSplitRequest(split) ? requestCopy.title : copy.title)

/**
 * The top of a share's pages: who pays whom, how much, and what for. A request link's split reads
 * as its long link does: the requester, the amount when it sets one, and the note.
 */
export function shareHeading(
  split: Split,
  share: number,
): { title: string; amount?: string; caption?: string } {
  const s = split.shares[share]!
  const name = payerName(s.payer)
  const tag = split.requester.tag
  if (isSplitRequest(split))
    return {
      title: fmt(requestCopy.payTag, { tag }),
      ...(!isAnyAmountRequest(split) && { amount: shareAmount(split, s.amountAtomic) }),
      ...(split.note && { caption: split.note }),
    }
  return {
    title: name ? fmt(copy.payNamed, { name, tag }) : fmt(copy.payTag, { tag }),
    amount: shareAmount(split, s.amountAtomic),
    caption: split.note ? fmt(copy.yourShareOf, { note: split.note }) : copy.yourShare,
  }
}

/** What paying share `share` of `split` asks for, as a way's page shows it; no amount for any amount. */
export const shareAsk = (split: Split, share: number): PayAsk => ({
  tag: split.requester.tag,
  decimals: split.token.decimals,
  ...(!isAnyAmountRequest(split) && { amountAtomic: split.shares[share]!.amountAtomic }),
  ...(split.note && { note: split.note }),
})

/** The paid page's line: the share's amount, or for a request link, whom the payer paid. */
export function paidTitle(split: Split, share: number): string {
  const amount = shareAmount(split, split.shares[share]!.amountAtomic)
  if (!isSplitRequest(split)) return fmt(copy.youPaid, { amount })
  if (isAnyAmountRequest(split)) return copy.paidRow
  return fmt(requestCopy.youPaidTag, { tag: split.requester.tag, amount })
}

/**
 * Where a signed-in payer pays a request link's split for any amount: the send screen, which asks
 * for the amount and fulfills the share's request, as a long link for any amount does.
 */
export function anyAmountSend(
  split: Split,
  seed: Uint8Array,
  link: string,
): { to: string; state: ContactPayRouteState } {
  const tag = split.requester.tag
  return {
    to: `/contacts/${encodeURIComponent(tag)}/send`,
    state: {
      request: {
        id: splitShareRequestId(seed, 0),
        tag,
        amount: "",
        source: "link",
        ...(split.requester.address && { requesterPin: split.requester.address }),
        ...(split.note && { note: split.note }),
        link,
      },
    },
  }
}

/**
 * What everyone paid into a fully paid split, as its page shows it: the dollars, then the cents set
 * apart. The cents round up, as each share's do.
 */
export function settledAmount(split: Pick<Split, "token" | "shares">): {
  amount: string
  cents: string
} {
  const total = shareAmount(
    split,
    split.shares.reduce((sum, s) => sum + s.amountAtomic, 0n),
  )
  const dot = total.lastIndexOf(".")
  return { amount: total.slice(0, dot), cents: total.slice(dot) }
}

/**
 * A share a signed-in payer opened from its split's or request's link, as Home's pay sheet takes it.
 * `claim`: this device said the payer paid it another way, so the sheet opens on its paid page.
 */
export interface LinkShare {
  share: PayableShare
  link: ShareLink
  claim?: Claim
  /** A request's long link: the payer can't remind the requester of a payment from it. */
  longLink?: true
  /** The requester's ways the link names, which name the way a claim says. */
  payDetails?: PayDetailsRef
}

/** The router state a split's link sends a signed-in payer Home with: the share's pay sheet. */
export interface LinkShareRoute {
  openLinkShare: LinkShare
}

/**
 * The router state of a split's link while it hosts a signup. The signup saves its account before
 * it leaves, and its exit replaces this state with its own.
 */
export interface SplitSignupRoute {
  next: string
  signup: true
}

/** Whether the split's link hosts a signup, so the page waits for the signup to leave. */
export function hostsSignup(state: unknown): boolean {
  return (state as Partial<SplitSignupRoute> | null)?.signup === true
}

/**
 * Share `share` of the split `seed` names, as a signed-in payer pays it from their balance: the
 * request it fulfills, and the requester's address the link pins.
 */
export function linkShare(split: Split, seed: Uint8Array, share: number, claim?: Claim): LinkShare {
  const { token, requester, note } = split
  return {
    share: {
      id: splitShareRequestId(seed, share),
      contactTag: requester.tag,
      amountAtomic: split.shares[share]!.amountAtomic.toString(),
      tokenDecimals: token.decimals,
      // A request link's split reads as a request in the pay sheet, not as a share of a bill.
      ...(!isSplitRequest(split) && { splitShare: true }),
      ...(note && { note }),
    },
    link: { ...(requester.address && { requesterPin: requester.address }) },
    ...(claim && { claim }),
    ...(claim && split.payDetails && { payDetails: split.payDetails }),
  }
}

/**
 * The share of a split a signed-in payer's sends already pay: `null` for none, `undefined` while
 * their sends are unknown.
 */
export type SentShare = number | null | undefined

/**
 * The share of the split `seed` names that the account's sends pay, from each source of its rows.
 * A source still loading or that failed to read leaves it unknown, unless another shows the send.
 */
export function splitSentShare(
  sources: readonly SentRows[],
  split: Split,
  seed: Uint8Array,
): SentShare {
  const sent = split.shares.map((_, i) => shareSentIn(sources, splitShareRequestId(seed, i)))
  const share = sent.indexOf(true)
  if (share !== -1) return share
  return sent.includes(undefined) ? undefined : null
}

/**
 * Which of the requester's own splits a link shows: the record created at the same moment with the
 * same bill. Undefined while this device holds no such record.
 */
export function ownSplitIndex(records: readonly SplitRecord[], split: Split): number | undefined {
  const same = (record: SplitRecord) =>
    record.createdAt === split.createdAt &&
    record.mineAtomic === split.mineAtomic &&
    record.token.address === split.token.address &&
    record.shares.length === split.shares.length &&
    record.shares.every((share, i) => share.amountAtomic === split.shares[i]!.amountAtomic)
  return records.find(same)?.index
}
