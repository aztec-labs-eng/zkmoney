/** What a Vault's utility reads return, as plain values. */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"

/** The Vault's notes as plain values. */
export type VaultView = {
  /** Deposited funds, card credit and repaid shortfalls: the sums of the Vault's ledger notes. */
  deposits: bigint
  credit: bigint
  repaid: bigint
  depositNotes: number
  caps: { from: bigint; until: bigint; perTx: bigint; perDay: bigint }[]
  cards: { commitment: Fr; removedAt: bigint }[]
  images: { from: bigint; until: bigint; images: Fr[] }[]
  requests: { amount: bigint; due: bigint }[]
  controller: { current: AztecAddress; next: AztecAddress; nextFrom: bigint }
}

/** The `removed_at` and `until` of a note that is in force for ever. */
export const NEVER = 0xffffffffffffffffn

export type Rec = { [key: string]: unknown }
export type BoundedVec<T> = { storage: T[]; len: bigint | number }

export function items<T>(vec: BoundedVec<T>): T[] {
  return vec.storage.slice(0, Number(vec.len))
}

export function big(value: unknown): bigint {
  if (typeof value === "bigint") return value
  if (typeof value === "number") return BigInt(value)
  if (value instanceof Fr) return value.toBigInt()
  if (typeof value === "object" && value !== null && "toBigInt" in value) {
    return (value as { toBigInt(): bigint }).toBigInt()
  }
  return BigInt(String(value))
}

/** The notes of one paged Vault view, each page of `PAGE` notes at most. */
export const PAGE = 10

/** What the Vault's utility reads return, every page of each joined. */
export type RawVaultReads = {
  credit: unknown
  deposits: Rec[]
  repayments: Rec[]
  caps: Rec[]
  cards: Rec[]
  images: Rec[]
  requests: Rec[]
  controller: Rec
}

const total = (notes: Rec[]) => notes.reduce((sum, note) => sum + big(note.amount), 0n)

export function toVaultView(raw: RawVaultReads): VaultView {
  return {
    deposits: total(raw.deposits),
    credit: big(raw.credit),
    repaid: total(raw.repayments),
    depositNotes: raw.deposits.length,
    caps: raw.caps.map((c) => ({
      from: big(c.from),
      until: big(c.until),
      perTx: big(c.per_tx),
      perDay: big(c.per_day),
    })),
    cards: raw.cards.map((c) => ({
      commitment: new Fr(big(c.commitment)),
      removedAt: big(c.removed_at),
    })),
    images: raw.images.map((c) => ({
      from: big(c.from),
      until: big(c.until),
      images: (c.images as unknown[]).map((i) => new Fr(big(i))),
    })),
    requests: raw.requests.map((c) => ({ amount: big(c.amount), due: big(c.due) })),
    controller: {
      current: raw.controller.current as AztecAddress,
      next: raw.controller.next as AztecAddress,
      nextFrom: big(raw.controller.next_from),
    },
  }
}
