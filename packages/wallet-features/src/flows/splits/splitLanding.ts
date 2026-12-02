/**
 * What a payer sees on a split's link: the shares still owed and who has paid, the ways the
 * requester takes payment, and each way's details to copy.
 */
import { formatUnits } from "viem"
import {
  BANK_FORMATS,
  methodsFor,
  payAppLink,
  type FoundPayDetails,
  type FoundSplit,
  type PayDetails,
  type PayMethod,
  type QueryState,
  type Split,
  type SplitPayer,
} from "@obsidion/front-core/headless"
import { fmt } from "../../fmt"
import { toCents, usdFromCents } from "../../format"
import { truncateMiddle } from "../../truncateMiddle"
import methodCopy from "../../payDetails/payMethods.copy"
import copy from "../../splits/SplitLandingScreen/SplitLandingScreen.copy"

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
  details: QueryState<FoundPayDetails | null>,
): SplitLink {
  if (found.status === "pending") return { kind: "loading" }
  if (found.status === "failed") return { kind: "failed", error: found.error }
  if (!found.value) return { kind: "missing" }
  const read = details.status === "ready" ? details.value : null
  return { kind: "ready", split: found.value, methods: splitPayMethods(found.value, read) }
}

/** A share a payer can take: an owed one on the list, or the open place for whoever is not. */
export interface ShareChoice {
  share: number
  /** The payer's name or tag; none for the open place. */
  name?: string
  amount: string
}

export interface SplitPicker {
  /** Nobody owes anything: every share is paid, or the requester stopped asking. */
  settled: boolean
  /** Every share asks for the same amount. */
  sameAmount: boolean
  /** The owed shares on the list, then the open place when one is owed. */
  choices: readonly ShareChoice[]
  /** Who has paid, and where nobody can take an open place, who to ask. */
  foot?: string
}

/** A share's name as the list shows it; none for the open place. */
export const payerName = (payer: SplitPayer): string | undefined =>
  "tag" in payer ? payer.tag : "name" in payer ? payer.name : undefined

/** A share's amount in dollars, its cents rounded up so the payer never sends short. */
export const shareAmount = (split: Pick<Split, "token">, amountAtomic: bigint): string =>
  usdFromCents(toCents(amountAtomic, split.token.decimals, true))

/** The share's amount as the payer types it into another app: dollars and cents, no sign. */
function typedAmount(split: Pick<Split, "token">, amountAtomic: bigint): string {
  const cents = toCents(amountAtomic, split.token.decimals, true)
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`
}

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

/** The split's list as a payer picks from it. */
export function splitPicker(split: Split): SplitPicker {
  const owed = split.cancelled
    ? []
    : split.shares.flatMap((s, share) => (s.state === "owed" ? [{ s, share }] : []))
  const listed = owed.flatMap(({ s, share }) => {
    const name = payerName(s.payer)
    return name === undefined ? [] : [{ share, name, amount: shareAmount(split, s.amountAtomic) }]
  })
  const open = owed.find(({ s }) => "open" in s.payer)
  const choices = open
    ? [...listed, { share: open.share, amount: shareAmount(split, open.s.amountAtomic) }]
    : listed
  const first = split.shares[0]?.amountAtomic
  const foot = [
    paidLine(split),
    open ? undefined : fmt(copy.askToAdd, { tag: split.requester.tag }),
  ]
    .filter((line) => line !== undefined)
    .join(" ")
  return {
    settled: choices.length === 0,
    sameAmount: split.shares.every((s) => s.amountAtomic === first),
    choices,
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

/** The requester's ways to be paid that the split shows, in its order. */
export function splitPayMethods(
  split: Pick<Split, "payDetails">,
  details: PayDetails | null | undefined,
): PayMethod[] {
  return split.payDetails && details ? methodsFor(details, split.payDetails.methods) : []
}

/** A way's row on the payer's list of ways to pay. */
export function payMethodRow(method: PayMethod): { title: string; body: string } {
  switch (method.kind) {
    case "bank":
      return { title: copy.bankTransfer, body: copy.bankBody }
    case "app":
      return { title: methodCopy.apps[method.app], body: method.handle }
    case "crypto":
      return {
        title: methodCopy.networks[method.network],
        body: truncateMiddle(method.address, 12),
      }
    case "other":
      return { title: method.label, body: method.details }
  }
}

/** One detail of a way to pay: what it is, what it shows, and what its copy button copies. */
export interface MethodDetail {
  label: string
  shown: string
  value: string
}

export interface MethodPage {
  title: string
  how: string
  details: readonly MethodDetail[]
  /** The app's own page that pays the handle, where it has one, and its button's words. */
  open?: { label: string; href: string }
}

const detail = (label: string, value: string, shown = value): MethodDetail => ({
  label,
  shown,
  value,
})

/** How a bank prints a detail: a sort code in pairs, an IBAN in groups of four. */
function printed(key: string, value: string): string {
  if (key === "sortCode") return value.replace(/(\d{2})(?=\d)/g, "$1-")
  if (key === "iban") return value.replace(/(.{4})(?=.)/g, "$1 ")
  return value
}

/** The page that pays share `share` of `split` by `method`. */
export function payMethodPage(split: Split, share: number, method: PayMethod): MethodPage {
  const tag = split.requester.tag
  const s = split.shares[share]!
  const amount = detail(
    copy.method.amount,
    typedAmount(split, s.amountAtomic),
    shareAmount(split, s.amountAtomic),
  )
  const note = split.note ? [detail(copy.method.note, split.note)] : []
  switch (method.kind) {
    case "bank": {
      const fields = BANK_FORMATS[method.format].fields.flatMap(({ key }) => {
        const value = method.fields[key]
        return value ? [detail(methodCopy.bankFields[key], value, printed(key, value))] : []
      })
      return {
        title: fmt(copy.method.bank, { tag }),
        how: copy.method.bankHow,
        details: [
          detail(copy.method.name, method.name),
          ...fields,
          ...(split.note ? [detail(copy.method.reference, split.note)] : []),
        ],
      }
    }
    case "app": {
      const app = methodCopy.apps[method.app]
      const href = payAppLink(method.app, method.handle)
      return {
        title: fmt(copy.method.app, { tag, app }),
        how: fmt(copy.method.appHow, { app }),
        details: [detail(app, method.handle), amount, ...note],
        ...(href && { open: { label: fmt(copy.method.open, { app }), href } }),
      }
    }
    case "crypto": {
      const network = methodCopy.networks[method.network]
      return {
        title: fmt(copy.method.crypto, { tag, network }),
        how: copy.method.cryptoHow,
        details: [detail(network, method.address), amount, ...note],
      }
    }
    case "other":
      return {
        title: fmt(copy.method.other, { tag, label: method.label }),
        how: copy.method.otherHow,
        details: [detail(method.label, method.details), amount, ...note],
      }
  }
}

/** The paid page's line: the share's amount. */
export const paidTitle = (split: Split, share: number): string =>
  fmt(copy.youPaid, { amount: shareAmount(split, split.shares[share]!.amountAtomic) })

/** The share's amount as a send screen takes it, in whole tokens. */
export const shareTokens = (split: Pick<Split, "token" | "shares">, share: number): string =>
  formatUnits(split.shares[share]!.amountAtomic, split.token.decimals)
