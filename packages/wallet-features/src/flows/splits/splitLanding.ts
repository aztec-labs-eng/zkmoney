import {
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
import copy from "../../splits/SplitLandingScreen/SplitLandingScreen.copy"
import { shareSentIn, type SentRows } from "../../splits/sharePay"
import { payAmount, type PayAsk } from "../requests/payMethods"
import type { Claim } from "../requests/requestLandingTransition"
import type { PayableShare, ShareLink } from "./sharePayFlow"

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

export interface ShareChoice {
  share: number
  name: string
  amount: string
}

export interface PaidRow {
  name: string
  detail?: string
}

export interface OpenPlace {
  share: number
  amount: string
  paid: boolean
}

export interface SplitPicker {
  settled: boolean
  cancelled: boolean
  total: string
  people: number
  caption: string
  choices: readonly ShareChoice[]
  paid: readonly PaidRow[]
  open?: number
  places?: readonly OpenPlace[]
  place?: number
  own: boolean
  chosen?: number
  ask?: string
}

export const payerName = (payer: SplitPayer): string | undefined =>
  "tag" in payer ? payer.tag : "name" in payer ? payer.name : undefined

export const shareAmount = (split: Pick<Split, "token">, amountAtomic: bigint): string =>
  payAmount(split.token.decimals, amountAtomic)

function requesterRow({ requester, mineAtomic }: Split): PaidRow[] {
  if (mineAtomic === 0n) return []
  const tag = fmt(copy.requesterTag, { tag: requester.tag })
  return [requester.name ? { name: requester.name, detail: tag } : { name: tag }]
}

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

export const shareAsk = (split: Split, share: number): PayAsk => ({
  tag: split.requester.tag,
  decimals: split.token.decimals,
  amountAtomic: split.shares[share]!.amountAtomic,
  ...(split.note && { note: split.note }),
})

export const paidTitle = (split: Split, share: number): string =>
  fmt(copy.youPaid, { amount: shareAmount(split, split.shares[share]!.amountAtomic) })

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

export interface LinkShare {
  share: PayableShare
  link: ShareLink
  claim?: Claim
  payDetails?: PayDetailsRef
}

export interface LinkShareRoute {
  openLinkShare: LinkShare
}

export interface SplitSignupRoute {
  next: string
  signup: true
}

export function hostsSignup(state: unknown): boolean {
  return (state as Partial<SplitSignupRoute> | null)?.signup === true
}

export function linkShare(split: Split, seed: Uint8Array, share: number, claim?: Claim): LinkShare {
  const { token, requester, note } = split
  return {
    share: {
      id: splitShareRequestId(seed, share),
      contactTag: requester.tag,
      amountAtomic: split.shares[share]!.amountAtomic.toString(),
      tokenDecimals: token.decimals,
      splitShare: true,
      ...(note && { note }),
    },
    link: { ...(requester.address && { requesterPin: requester.address }) },
    ...(claim && { claim }),
    ...(claim && split.payDetails && { payDetails: split.payDetails }),
  }
}

export type SentShare = number | null | undefined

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

export function ownSplitIndex(records: readonly SplitRecord[], split: Split): number | undefined {
  const same = (record: SplitRecord) =>
    record.createdAt === split.createdAt &&
    record.mineAtomic === split.mineAtomic &&
    record.token.address === split.token.address &&
    record.shares.length === split.shares.length &&
    record.shares.every((share, i) => share.amountAtomic === split.shares[i]!.amountAtomic)
  return records.find(same)?.index
}
