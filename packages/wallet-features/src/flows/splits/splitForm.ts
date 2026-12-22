import { parseUnits } from "viem"
import type { ErrorCode } from "@obsidion/core/errors"
import {
  MAX_SPLIT_SHARES,
  isSplitName,
  normalizeAmountInput,
  normalizeTag,
  type SplitPayer,
} from "@obsidion/front-core/headless"

export interface SplitPlace {
  payer: SplitPayer
  amount: string
}

export type NamedPayer = Exclude<SplitPayer, { open: true }>

export type SplitStep = "form" | "ways"

export interface SplitFailure {
  code?: ErrorCode
  data?: Readonly<Record<string, string>>
}

export interface SplitScreenState {
  step: SplitStep
  total: string
  note: string
  places: readonly SplitPlace[]
  custom: boolean
  mine: string
  myName: string
  decimals?: number
  ways?: readonly number[]
  refusal?: AddRefusal
  checking?: string
  creating: boolean
  failure?: SplitFailure
}

export type SplitScreenEvent =
  | { type: "total"; value: string }
  | { type: "note"; value: string }
  | { type: "more" }
  | { type: "fewer" }
  | { type: "checking"; tag: string }
  | { type: "add"; payer: NamedPayer }
  | { type: "refused"; refusal: AddRefusal }
  | { type: "remove"; place: number }
  | { type: "rename"; place: number; name: string }
  | { type: "typing" }
  | { type: "custom"; each: string; mine: string }
  | { type: "amount"; place: number; value: string }
  | { type: "mine"; value: string }
  | { type: "myName"; name: string }
  | { type: "token"; decimals: number }
  | { type: "step"; step: SplitStep }
  | { type: "way"; id: number; on: boolean; saved: readonly number[] }
  | { type: "creating" }
  | { type: "failed"; failure: SplitFailure }

const OPEN: SplitPlace = { payer: { open: true }, amount: "" }
const isOpen = (place: SplitPlace) => "open" in place.payer

export const atLimit = (s: Pick<SplitScreenState, "places">): boolean =>
  s.places.length >= MAX_SPLIT_SHARES

export const listFull = (s: Pick<SplitScreenState, "places">): boolean =>
  atLimit(s) && !s.places.some(isOpen)

export const splitScreenStart = (total = "", note = ""): SplitScreenState => ({
  step: "form",
  total,
  note,
  places: [OPEN],
  custom: false,
  mine: "",
  myName: "",
  creating: false,
})

export function splitScreenTransition(s: SplitScreenState, e: SplitScreenEvent): SplitScreenState {
  const { places } = s
  switch (e.type) {
    case "total":
      return { ...s, total: e.value }
    case "note":
      return { ...s, note: e.value }
    case "more":
      return atLimit(s) ? s : { ...s, places: [...places, OPEN] }
    case "fewer": {
      const last = places.at(-1)
      return places.length > 1 && last && isOpen(last) ? { ...s, places: places.slice(0, -1) } : s
    }
    case "checking":
      return { ...s, checking: e.tag, refusal: undefined }
    case "add": {
      if (listFull(s)) return { ...s, checking: undefined }
      const open = places.findIndex(isOpen)
      const added = { payer: e.payer, amount: open < 0 ? "" : places[open]!.amount }
      return {
        ...s,
        refusal: undefined,
        checking: undefined,
        places:
          open < 0 ? [...places, added] : places.map((place, i) => (i === open ? added : place)),
      }
    }
    case "refused":
      return { ...s, refusal: e.refusal, checking: undefined }
    case "remove": {
      if (!places[e.place]) return s
      const rest = places.filter((_, i) => i !== e.place)
      return { ...s, places: s.custom ? rest : [...rest, OPEN] }
    }
    case "rename": {
      const place = places[e.place]
      const name = e.name.trim()
      if (!place || "tag" in place.payer || (name && !isSplitName(name))) return s
      const payer: SplitPayer = name ? { name } : { open: true }
      return { ...s, places: places.map((p, i) => (i === e.place ? { ...p, payer } : p)) }
    }
    case "typing":
      return s.refusal ? { ...s, refusal: undefined } : s
    case "custom":
      return {
        ...s,
        custom: true,
        mine: e.mine,
        places: places.map((place) => ({ ...place, amount: e.each })),
      }
    case "amount":
      return {
        ...s,
        places: places.map((place, i) => (i === e.place ? { ...place, amount: e.value } : place)),
      }
    case "mine":
      return { ...s, mine: e.value }
    case "myName": {
      const name = e.name.trim()
      return name && !isSplitName(name) ? s : { ...s, myName: name }
    }
    case "token":
      return { ...s, decimals: e.decimals }
    case "step":
      return { ...s, step: e.step, failure: undefined }
    case "way": {
      const shown = s.ways ?? e.saved
      const ways = e.on ? [...new Set([...shown, e.id])] : shown.filter((id) => id !== e.id)
      return { ...s, ways }
    }
    case "creating":
      return { ...s, creating: true, failure: undefined }
    case "failed":
      return { ...s, creating: false, failure: e.failure }
  }
}

export function amountOf(text: string, decimals: number): bigint | undefined {
  const typed = normalizeAmountInput(text.trim().replace(/^\$/, ""))
  if (!/^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(typed)) return undefined
  return parseUnits(typed, decimals)
}

export interface SplitFormView {
  total?: bigint
  amounts: readonly (bigint | undefined)[]
  mine?: bigint
  each?: bigint
  back?: bigint
  left?: bigint
  fill?: number | "mine"
  ready: boolean
}

export function evenShare(total: bigint, people: number, decimals: number): bigint {
  const cent = 10n ** BigInt(Math.max(decimals - 2, 0))
  return (total / BigInt(people) / cent) * cent
}

export function splitFormView(s: SplitScreenState): SplitFormView {
  const { decimals, places } = s
  const total = decimals === undefined ? undefined : amountOf(s.total, decimals)
  if (decimals === undefined || !total)
    return { amounts: places.map(() => undefined), ready: false }
  if (!s.custom) {
    const each = evenShare(total, places.length + 1, decimals)
    const mine = total - each * BigInt(places.length)
    return {
      total,
      amounts: places.map(() => each),
      mine,
      each,
      back: total - mine,
      ready: each > 0n,
    }
  }
  const amounts = places.map((place) => amountOf(place.amount, decimals))
  const mine = s.mine.trim() ? amountOf(s.mine, decimals) : 0n
  const left = amounts.reduce<bigint>((sum, a) => sum - (a ?? 0n), total - (mine ?? 0n))
  const empty: (number | "mine")[] = [
    ...(s.mine.trim() ? [] : ["mine" as const]),
    ...places.flatMap((place, i) => (place.amount.trim() ? [] : [i])),
  ]
  return {
    total,
    amounts,
    mine,
    back: mine === undefined ? undefined : total - mine,
    left,
    fill: left > 0n && empty.length === 1 ? empty[0] : undefined,
    ready:
      mine !== undefined &&
      left === 0n &&
      places.length > 0 &&
      amounts.every((a) => a !== undefined && a > 0n),
  }
}

export const shownWays = (s: Pick<SplitScreenState, "ways">, saved: readonly number[]) =>
  s.ways ? saved.filter((id) => s.ways!.includes(id)) : saved

export type AddRefusal = "empty" | "self" | "already" | "long"

export function payerOf(
  typed: string,
  s: Pick<SplitScreenState, "places">,
  ownTag: string | undefined,
): NamedPayer | AddRefusal {
  const value = typed.trim()
  if (!value) return "empty"
  const tag = value.startsWith("@") ? normalizeTag(value) : null
  if (tag) {
    if (tag === ownTag) return "self"
    if (s.places.some((p) => "tag" in p.payer && p.payer.tag === tag)) return "already"
    return { tag }
  }
  return nameOf(value, s)
}

export function nameOf(
  typed: string,
  s: Pick<SplitScreenState, "places">,
): { name: string } | AddRefusal {
  const value = typed.trim().replace(/^@/, "")
  if (!value) return "empty"
  if (!isSplitName(value)) return "long"
  const lower = value.toLowerCase()
  if (s.places.some((p) => "name" in p.payer && p.payer.name.toLowerCase() === lower))
    return "already"
  return { name: value }
}
