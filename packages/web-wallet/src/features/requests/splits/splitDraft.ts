import {
  MAX_SPLIT_NAME,
  MAX_SPLIT_SHARES,
  normalizeTag,
  type SplitPayer,
} from "@obsidion/front-core"
import { decimalInput, parseAmount } from "../../../ui/format"

/** Someone the bill is split with, and what they were asked in Custom amounts, as typed. */
export interface DraftPerson {
  payer: SplitPayer
  amount: string
}

export type SplitMode = "equal" | "custom"

export type DraftError = "noAmount" | "noPeople" | "badAmount" | "tooMuch" | "tooSmall"

/** What each person owes and what is left for the requester, in cents; an error when it can't be asked. */
export interface DraftSplit {
  mine: number
  shares: number[]
  error?: DraftError
}

const cents = (amount: number) => Math.round(amount * 100)

/** A typed amount, `$` and all, in dollars; null for none or a bad one. */
function typedAmount(input: string): number | null {
  const raw = input.trim().replace(/^\$/, "")
  const n = raw ? parseAmount(decimalInput(raw)) : NaN
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * The split of `total` between the requester and `people`. Equally gives everyone the same whole
 * cents and the requester what is left over; Custom amounts asks each person what they were given
 * and leaves the rest to the requester.
 */
export function draftSplit(
  total: number | null,
  people: readonly DraftPerson[],
  mode: SplitMode,
): DraftSplit {
  const totalCents = total ? cents(total) : 0
  if (mode === "equal") {
    const each = Math.floor(totalCents / (people.length + 1))
    const shares = people.map(() => each)
    const mine = totalCents - each * people.length
    if (!totalCents) return { mine, shares, error: "noAmount" }
    if (people.length === 0) return { mine, shares, error: "noPeople" }
    return each > 0 ? { mine, shares } : { mine, shares, error: "tooSmall" }
  }
  const asked = people.map((p) => typedAmount(p.amount))
  const shares = asked.map((a) => (a ? cents(a) : 0))
  const mine = totalCents - shares.reduce((sum, s) => sum + s, 0)
  if (!totalCents) return { mine, shares, error: "noAmount" }
  if (people.length === 0) return { mine, shares, error: "noPeople" }
  if (shares.some((s) => s <= 0)) return { mine, shares, error: "badAmount" }
  return mine < 0 ? { mine, shares, error: "tooMuch" } : { mine, shares }
}

/** Cents as the amount a request is minted from: `"12.30"`. */
export const centsAmount = (value: number) => (value / 100).toFixed(2)

export type AddRefusal = "empty" | "self" | "already" | "full" | "long"

/**
 * Who a typed entry adds: a zk.money tag for `@tag` or a contact's tag or name, else a name.
 * Refused when it is the requester, someone already on the list, or past what a split holds.
 */
export function payerOf(
  typed: string,
  ctx: {
    ownTag?: string
    people: readonly DraftPerson[]
    contacts: readonly { tag: string; name?: string }[]
  },
): SplitPayer | AddRefusal {
  const value = typed.trim()
  if (!value) return "empty"
  if (ctx.people.length >= MAX_SPLIT_SHARES) return "full"
  const lower = value.toLowerCase()
  const asTag = normalizeTag(value)
  const contact = ctx.contacts.find(
    (c) => (asTag && normalizeTag(c.tag) === asTag) || c.name?.toLowerCase() === lower,
  )
  const tag = value.startsWith("@") ? normalizeTag(value) : contact && normalizeTag(contact.tag)
  if (tag) {
    if (tag === ctx.ownTag) return "self"
    if (ctx.people.some((p) => "tag" in p.payer && p.payer.tag === tag)) return "already"
    return { tag }
  }
  if (value.length > MAX_SPLIT_NAME) return "long"
  if (ctx.people.some((p) => "name" in p.payer && p.payer.name.toLowerCase() === lower))
    return "already"
  return { name: value }
}
