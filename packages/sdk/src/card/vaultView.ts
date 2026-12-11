/** What a Vault's utility reads return, as plain values. */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"

/** The reads of `Vault.read`, with each BoundedVec and field turned into a plain value. */
export type VaultView = {
  /** Deposited funds, card credit, repaid shortfalls: the three sums of the Vault's ledger. */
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

type Rec = { [key: string]: unknown }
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

export type RawVaultReads = {
  ledger: bigint[]
  depositCount: bigint | number
  caps: BoundedVec<Rec>
  cards: BoundedVec<Rec>
  images: BoundedVec<Rec>
  requests: BoundedVec<Rec>
  controller: Rec
}

export function toVaultView(raw: RawVaultReads): VaultView {
  return {
    deposits: big(raw.ledger[0]),
    credit: big(raw.ledger[1]),
    repaid: big(raw.ledger[2]),
    depositNotes: Number(raw.depositCount),
    caps: items(raw.caps).map((c) => ({
      from: big(c.from),
      until: big(c.until),
      perTx: big(c.per_tx),
      perDay: big(c.per_day),
    })),
    cards: items(raw.cards).map((c) => ({
      commitment: new Fr(big(c.commitment)),
      removedAt: big(c.removed_at),
    })),
    images: items(raw.images).map((c) => ({
      from: big(c.from),
      until: big(c.until),
      images: (c.images as unknown[]).map((i) => new Fr(big(i))),
    })),
    requests: items(raw.requests).map((c) => ({ amount: big(c.amount), due: big(c.due) })),
    controller: {
      current: raw.controller.current as AztecAddress,
      next: raw.controller.next as AztecAddress,
      nextFrom: big(raw.controller.next_from),
    },
  }
}
