/** What a payer sees on a split's link: the shares still owed, who has paid, and each step's top. */
import {
  splitShareRequestId,
  type FoundSplit,
  type PayMethod,
  type QueryState,
  type Split,
  type SplitPayer,
} from "@obsidion/front-core/headless"
import { fmt } from "../../fmt"
import copy from "../../splits/SplitLandingScreen/SplitLandingScreen.copy"
import { shareSentIn, type SentRows } from "../../splits/sharePay"
import { payAmount, type PayAsk } from "../requests/payMethods"
import type { PayableShare, ShareLink } from "./sharePayFlow"
import { evenShare } from "./splitForm"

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

/**
 * A share a payer can take: an owed one on the list, by its payer's name or tag and its amount, or
 * the open place for whoever is not.
 */
export type ShareChoice =
  | { share: number; name: string; amount: string }
  | { share: number; open: true }

export interface SplitPicker {
  /** Nobody owes anything: every share is paid, or the requester stopped asking. */
  settled: boolean
  /** The requester cancelled the split, so nobody can pay it. */
  cancelled: boolean
  /** The bill: every share and the requester's own part. */
  total: string
  /** Everyone splitting the bill, the requester included. */
  people: number
  /** Each share is what an even split of the bill gives. */
  even: boolean
  /** The owed shares on the list, then the open place when one is owed. */
  choices: readonly ShareChoice[]
  /**
   * The open place a payer takes without being asked who they are: the list names nobody, as the
   * split names nobody or everyone it names has paid.
   */
  place?: number
  /** The list offers the signed-in payer their own share alone. */
  own: boolean
  /**
   * The share Continue pays: the open place when the list names nobody, the signed-in payer's own,
   * or the payer's pick while the list still offers it.
   */
  chosen?: number
  /** Who has paid, and where nobody can take an open place, who to ask. */
  foot?: string
}

/** A share's name as the list shows it; none for the open place. */
export const payerName = (payer: SplitPayer): string | undefined =>
  "tag" in payer ? payer.tag : "name" in payer ? payer.name : undefined

/** A share's amount in dollars, its cents rounded up so the payer never sends short. */
export const shareAmount = (split: Pick<Split, "token">, amountAtomic: bigint): string =>
  payAmount(split.token.decimals, amountAtomic)

/** Who has paid: up to two by name, then a count of the rest. */
function paidLine(split: Split): string | undefined {
  const paid = split.shares.filter((s) => s.state !== "owed")
  const names = paid.flatMap((s) => payerName(s.payer) ?? [])
  const [first, second] = names
  if (first === undefined) {
    if (paid.length === 0) return undefined
    return paid.length === 1 ? copy.paid.onePerson : fmt(copy.paid.people, { count: paid.length })
  }
  if (paid.length === 1) return fmt(copy.paid.one, { first })
  if (paid.length === 2 && second !== undefined) return fmt(copy.paid.two, { first, second })
  const count = paid.length - 1
  return count === 1 ? fmt(copy.paid.oneOther, { first }) : fmt(copy.paid.others, { first, count })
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
  const listed = (own ? [own] : owed).flatMap(({ s, share }) => {
    const name = payerName(s.payer)
    return name === undefined ? [] : [{ share, name, amount: shareAmount(split, s.amountAtomic) }]
  })
  const open = own ? undefined : owed.find(({ s }) => "open" in s.payer)
  const choices: ShareChoice[] = open ? [...listed, { share: open.share, open: true }] : listed
  const place = open && listed.length === 0 ? open.share : undefined
  const chosen = place ?? own?.share ?? choices.find((c) => c.share === picked)?.share
  const total = split.shares.reduce((sum, s) => sum + s.amountAtomic, split.mineAtomic)
  const people = split.shares.length + 1
  const each = evenShare(total, people, split.token.decimals)
  const foot = [
    paidLine(split),
    open || own ? undefined : fmt(copy.askToAdd, { tag: split.requester.tag }),
  ]
    .filter((line) => line !== undefined)
    .join(" ")
  return {
    settled: choices.length === 0,
    cancelled: split.cancelled,
    total: shareAmount(split, total),
    people,
    even: split.shares.every((s) => s.amountAtomic === each),
    choices,
    ...(place !== undefined && { place }),
    own: !!own,
    ...(chosen !== undefined && { chosen }),
    ...(foot && { foot }),
  }
}

/** The top of a share's pages: who pays whom, how much, and what for. */
export function shareHeading(split: Split, share: number) {
  const s = split.shares[share]!
  const name = payerName(s.payer)
  const tag = split.requester.tag
  return {
    title: name ? fmt(copy.payNamed, { name, tag }) : fmt(copy.payTag, { tag }),
    amount: shareAmount(split, s.amountAtomic),
    caption: split.note ? fmt(copy.yourShareOf, { note: split.note }) : copy.yourShare,
  }
}

/** What paying share `share` of `split` asks for, as a way's page shows it. */
export const shareAsk = (split: Split, share: number): PayAsk => ({
  tag: split.requester.tag,
  decimals: split.token.decimals,
  amountAtomic: split.shares[share]!.amountAtomic,
  ...(split.note && { note: split.note }),
})

/** The paid page's line: the share's amount. */
export const paidTitle = (split: Split, share: number): string =>
  fmt(copy.youPaid, { amount: shareAmount(split, split.shares[share]!.amountAtomic) })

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

/** A share a signed-in payer opened from its split's link, as Home's pay sheet takes it. */
export interface LinkShare {
  share: PayableShare
  link: ShareLink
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
export function linkShare(split: Split, seed: Uint8Array, share: number): LinkShare {
  const { token, requester, note } = split
  return {
    share: {
      id: splitShareRequestId(seed, share),
      contactTag: requester.tag,
      amountAtomic: split.shares[share]!.amountAtomic.toString(),
      tokenDecimals: token.decimals,
      ...(note && { note }),
    },
    link: { ...(requester.address && { requesterPin: requester.address }) },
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
