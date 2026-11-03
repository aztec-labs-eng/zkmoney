import type { Address, Hex } from "viem"

/** One way buyers pay the user: an app, its currencies and the user's handle there. */
export interface CashOutPayout {
  platform: string
  currencies: readonly string[]
  payee: string
}

/**
 * Where a cash-out is:
 * - `withdrawing`: the burn is on its way to L1, where the route runs.
 * - `minting`: the route ran; the USDC waits for Circle's attestation and its mint on Base.
 * - `listing`: the USDC is on Base; the Peer order is not open yet.
 * - `selling`: the order is open, and buyers fill it.
 * - `returning`: unsold USDC is crossing back to a fresh deposit address.
 * - `done`: sold, or what was left came back.
 * - `failed`: stopped on an error the task cannot get past; the funds stay at `address`.
 */
export type CashOutPhase =
  | "withdrawing"
  | "minting"
  | "listing"
  | "selling"
  | "returning"
  | "done"
  | "failed"

export interface CashOutRecord {
  /** The Base account, lowercased: one per cash-out. */
  id: string
  /** The account's derivation index. */
  index: number
  address: Address
  payouts: readonly CashOutPayout[]
  /** DAI the burn took, and the least USDC the route lands on Base. */
  amount: bigint
  minUsdc: bigint
  /** The withdrawal record of the burn. */
  withdrawal: string
  phase: CashOutPhase
  createdAt: number
  updatedAt: number
  /** The L1 tx that released the burn and ran the route. */
  releaseTx?: Hex
  mintTx?: Hex
  /** `escrow_onchainId`, Peer's key for the order. */
  depositId?: string
  /** USDC the order holds, buyers bought, and Peer handed back. */
  listed?: bigint
  sold?: bigint
  /** The user asked to stop selling. */
  stopping?: boolean
  /** The bridge-back tx on Base, and the deposit address it pays. */
  returnTx?: Hex
  returnTo?: Address
  error?: string
}

export type CashOutEvent =
  | { type: "released"; tx: Hex }
  /** `tx` is absent when the USDC was minted by someone else. */
  | { type: "minted"; tx?: Hex }
  | { type: "listed"; depositId: string; amount: bigint }
  | { type: "progress"; sold: bigint; closed: boolean }
  | { type: "stop" }
  | { type: "returnSent"; tx: Hex; to: Address }
  | { type: "returned" }
  /** The bridge refunded the USDC on Base, so it goes again. */
  | { type: "returnRefunded" }
  | { type: "failed"; error: string }

export const CASH_OUT_TERMINAL: readonly CashOutPhase[] = ["done", "failed"]

/** The record after `event`, or the same record when the event does not apply to its phase. */
export function cashOutTransition(
  record: CashOutRecord,
  event: CashOutEvent,
  at: number,
): CashOutRecord {
  const next = (patch: Partial<CashOutRecord>): CashOutRecord => ({
    ...record,
    ...patch,
    updatedAt: at,
  })
  if (CASH_OUT_TERMINAL.includes(record.phase)) return record
  switch (event.type) {
    case "released":
      return record.phase === "withdrawing"
        ? next({ phase: "minting", releaseTx: event.tx })
        : record
    case "minted":
      return record.phase === "minting" ? next({ phase: "listing", mintTx: event.tx }) : record
    case "listed":
      return record.phase === "listing"
        ? next({ phase: "selling", depositId: event.depositId, listed: event.amount, sold: 0n })
        : record
    case "progress": {
      if (record.phase !== "selling") return record
      if (!event.closed) return next({ sold: event.sold })
      // A closed order with nothing left over is sold out; anything else comes back.
      const unsold = (record.listed ?? 0n) - event.sold
      return next({ sold: event.sold, phase: unsold > 0n ? "returning" : "done" })
    }
    case "stop":
      return record.stopping ? record : next({ stopping: true })
    case "returnSent":
      return record.phase === "returning"
        ? next({ returnTx: event.tx, returnTo: event.to })
        : record
    case "returnRefunded":
      return record.phase === "returning"
        ? next({ returnTx: undefined, returnTo: undefined })
        : record
    case "returned":
      return record.phase === "returning" ? next({ phase: "done" }) : record
    case "failed":
      return next({ phase: "failed", error: event.error })
  }
}
