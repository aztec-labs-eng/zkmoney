/**
 * What the wallet reads from the Vault itself: its utility views run in the user's PXE, which holds the
 * Vault's keys. These are the figures the Card System cannot change: the controller, the caps with
 * their pending change, the cards and the exit request.
 */
import type { Contract } from "@aztec-labs/aztec.js/contracts"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"

export interface ControllerView {
  current: AztecAddress
  pending: AztecAddress
  /** L2 unix seconds; 0 when no change is pending. */
  pendingFrom: bigint
}

/** Caps in USD cents. */
export interface CapsView {
  perTxn: bigint
  perDay: bigint
  pendingPerTxn: bigint
  pendingPerDay: bigint
  pendingFrom: bigint
}

export interface ExitView {
  /** Token base units. */
  requested: bigint
  paidOut: bigint
  /** L2 unix seconds; 0 when no exit was requested. */
  payoutAt: bigint
}

export interface CardView {
  cardId: string
  activeFrom: bigint
}

/** The caps that count at L2 time `now`. */
export function effectiveCaps(caps: CapsView, now: bigint): { perTxn: bigint; perDay: bigint } {
  const applies = caps.pendingFrom !== 0n && now >= caps.pendingFrom
  return applies
    ? { perTxn: caps.pendingPerTxn, perDay: caps.pendingPerDay }
    : { perTxn: caps.perTxn, perDay: caps.perDay }
}

/** The controller that counts at L2 time `now`. */
export function effectiveController(c: ControllerView, now: bigint): AztecAddress {
  return c.pendingFrom !== 0n && now >= c.pendingFrom ? c.pending : c.current
}

/** A provider card ID of at most 62 UTF-8 bytes, as two 31-byte Fields (the contract's `card_lo`, `card_hi`). */
export function packCardId(id: string): [bigint, bigint] {
  const bytes = Buffer.from(id, "utf8")
  if (bytes.length > 62) throw new Error(`card id longer than 62 bytes: ${id}`)
  const padded = Buffer.alloc(62)
  bytes.copy(padded)
  return [
    BigInt(`0x${padded.subarray(0, 31).toString("hex")}`),
    BigInt(`0x${padded.subarray(31).toString("hex")}`),
  ]
}

export function unpackCardId(lo: bigint, hi: bigint): string {
  const a = Buffer.from(lo.toString(16).padStart(62, "0"), "hex")
  const b = Buffer.from(hi.toString(16).padStart(62, "0"), "hex")
  return Buffer.concat([a, b]).toString("utf8").replace(/\0+$/, "")
}

type Fields = Record<string, unknown>

const simulated = <T>(r: unknown): T => {
  const o = r as { result?: unknown }
  return (o && typeof o === "object" && "result" in o ? o.result : r) as T
}
const big = (v: unknown): bigint =>
  typeof v === "bigint" ? v : BigInt((v as { toString(): string }).toString())

export interface VaultView {
  controller: ControllerView
  caps: CapsView
  cards: CardView[]
  exit: ExitView
}

/** Reads the Vault's state in the PXE of `viewer`, with the Vault in scope. */
export async function readVault(
  contract: Contract,
  viewer: AztecAddress,
  vault: AztecAddress,
): Promise<VaultView> {
  const run = async <T>(call: { simulate: (o: never) => Promise<unknown> }): Promise<T> =>
    simulated<T>(await call.simulate({ from: viewer, additionalScopes: [vault] } as never))
  const m = contract.methods
  const [c, caps, exit] = await Promise.all([
    run<Fields>(m.get_controller!()),
    run<Fields>(m.get_caps!()),
    run<Fields>(m.get_exit!()),
  ])
  const cards: CardView[] = []
  for (let offset = 0; ; offset += 10) {
    const page = await run<{ storage: Fields[]; len: unknown }>(m.get_cards!(offset))
    const len = Number(big(page.len))
    for (const n of page.storage.slice(0, len)) {
      cards.push({ cardId: unpackCardId(big(n.card_lo), big(n.card_hi)), activeFrom: big(n.active_from) })
    }
    if (len < 10) break
  }
  return {
    controller: {
      current: c.current as AztecAddress,
      pending: c.pending as AztecAddress,
      pendingFrom: big(c.pending_from),
    },
    caps: {
      perTxn: big(caps.per_txn),
      perDay: big(caps.per_day),
      pendingPerTxn: big(caps.pending_per_txn),
      pendingPerDay: big(caps.pending_per_day),
      pendingFrom: big(caps.pending_from),
    },
    cards,
    exit: { requested: big(exit.requested), paidOut: big(exit.paid_out), payoutAt: big(exit.payout_at) },
  }
}
