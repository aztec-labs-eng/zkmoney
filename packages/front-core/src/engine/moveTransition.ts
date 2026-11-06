import type { MoveRail } from "@obsidion/core/oxide"
import type { Address, Hash, Hex } from "viem"
import type { Failure } from "./errors"

export type MoveDirection = "in" | "out"

/**
 * `burning`: the burn's withdrawal record exists and its burn is not yet mined. `burned`: mined.
 * `released`: the release ran the route. `depositSeen`: the route's portal deposit is on L1.
 * `migrated`: a retired rollup's move that never settled there, whose funds only the upgrade
 * moves. `recovered`: the funds went back to an L1 address before the route ran. `claimed`,
 * `failed`, `migrated` and `recovered` are terminal.
 */
export type MovePhase =
  | "burning"
  | "burned"
  | "released"
  | "depositSeen"
  | "claimed"
  | "failed"
  | "migrated"
  | "recovered"

/** What a move was priced at when built, in base units. */
export interface MoveRecordQuote {
  /** What the route keeps: the burn less both tips and the bridge fee. */
  routed: bigint
  relayerTip: bigint
  /** What the conversion returns, and the floor the route holds it to. */
  conversionOut: bigint
  conversionMinOut: bigint
  /** What the terms step returns at the quoted rate, and the floor the route holds it to. */
  expectedOut: bigint
  minOut: bigint
}

/** What the holding's terms take now: a deposit in the asset, a redeem in the held token. */
export interface MoveLimits {
  maxDeposit: bigint
  maxRedeem: bigint
}

/** The figures a record keeps of a quote that may carry more. */
export const recordQuote = (quote: MoveRecordQuote): MoveRecordQuote => ({
  routed: quote.routed,
  relayerTip: quote.relayerTip,
  conversionOut: quote.conversionOut,
  conversionMinOut: quote.conversionMinOut,
  expectedOut: quote.expectedOut,
  minOut: quote.minOut,
})

/** The escrow a Sky escrow move's burn pays, and the DAI tip it pays whoever runs it. */
export interface MoveEscrow {
  factory: Address
  address: Address
  tip: bigint
}

/** One move: a burn to its rail's L1 target, keyed by its withdrawal's id. */
export interface MoveRecord {
  id: string
  /** The holding's feature. */
  featureId: string
  /** The port the move runs on; `executor` where absent. */
  rail?: MoveRail
  /** Set on a `skyEscrow` move. */
  escrow?: MoveEscrow
  direction: MoveDirection
  /** What left the source: the base's token moving in, the holding's moving out. */
  amount: bigint
  /** Absent on a move replayed from chain, which keeps no quote. */
  quote?: MoveRecordQuote
  route: { steps: string[]; payloadBytes: number }
  /** With the master secret, derives the deposit's claim secret and the recovery salt. */
  nonce: Hex
  /** What the route's portal deposit commits to. */
  recipientCommitment: Hex
  /** The L1 block the deposit is searched from. */
  scanFrom: bigint
  /** The last L1 block searched for the deposit without finding it. */
  scannedTo?: bigint
  /** The burn's withdrawal on L1, on a move replayed from chain: its release is read by it. */
  withdrawalId?: Hex
  phase: MovePhase
  startTime: number
  endTime?: number
  /** The terms' limits, read while the release waits. */
  observed?: { at: number } & MoveLimits
  l1?: { releaseTx?: Hash; depositTx?: Hash; recoveryTx?: Hash }
  /** Where a recovered move's funds went. */
  recoveredTo?: Address
  deposit?: { inboxIndex: bigint; amount: bigint; messageKey: Hex }
  failure?: Failure
  /** The burn's L2 tx, on a move rebuilt from the burn's recovery events. */
  replayedFrom?: string
}

/** The phases a replay finds a move in: not released yet, released, its deposit made, or recovered. */
export type ReplayedPhase = Extract<MovePhase, "burned" | "released" | "depositSeen" | "recovered">

export type MoveEvent =
  | {
      type: "built"
      record: Omit<MoveRecord, "phase" | "startTime" | "quote"> & { quote: MoveRecordQuote }
    }
  | {
      type: "replayed"
      record: Omit<MoveRecord, "phase" | "replayedFrom"> & {
        phase: ReplayedPhase
        replayedFrom: string
      }
    }
  | { type: "burned" }
  | { type: "released"; txHash?: Hash }
  | {
      type: "depositSeen"
      txHash: Hash
      deposit: { inboxIndex: bigint; amount: bigint; messageKey: Hex }
    }
  | { type: "claimed" }
  | { type: "observed"; limits: MoveLimits }
  /** The deposit search reached `to` without finding it. */
  | { type: "scanned"; to: bigint }
  | { type: "failed"; failure: Failure }
  /** The funds went back to `to` on L1, before the route ran. */
  | { type: "recovered"; txHash: Hash; to: Address }
  /** A record from a retired rollup's database, carried into this rollup's store. */
  | { type: "migrated"; record: MoveRecord }

const TERMINAL: ReadonlySet<MovePhase> = new Set(["claimed", "failed", "migrated", "recovered"])
const BEFORE_RELEASE: ReadonlySet<MovePhase> = new Set(["burning", "burned"])

export const isMoveSettled = (record: Pick<MoveRecord, "phase">) => TERMINAL.has(record.phase)

/**
 * The one place a move record changes; `undefined` leaves it as it is. `built`, `replayed` and
 * `migrated` alone create one, and a record keeps only {@link recordQuote}'s figures of its quote.
 * A migrated record keeps a terminal phase and takes `migrated` over any other, since nothing on
 * this rollup can finish it. Terminal phases take nothing. Only a move not yet released can fail
 * or be recovered: after the release its funds sit in the destination portal, and only their
 * claim remains.
 */
export function moveTransition(
  record: MoveRecord | undefined,
  event: MoveEvent,
  now: number,
): MoveRecord | undefined {
  if (event.type === "built") {
    if (record) return undefined
    return {
      ...event.record,
      quote: recordQuote(event.record.quote),
      phase: "burning",
      startTime: now,
    }
  }
  if (event.type === "replayed") return record ? undefined : event.record
  if (event.type === "migrated") {
    if (record) return undefined
    const { quote, ...rest } = event.record
    const moved = { ...rest, ...(quote ? { quote: recordQuote(quote) } : {}) }
    return isMoveSettled(moved) ? moved : { ...moved, phase: "migrated", endTime: now }
  }
  if (!record || TERMINAL.has(record.phase)) return undefined
  switch (event.type) {
    case "burned":
      return record.phase === "burning" ? { ...record, phase: "burned" } : undefined
    case "released":
      if (!BEFORE_RELEASE.has(record.phase)) return undefined
      return {
        ...record,
        phase: "released",
        ...(event.txHash ? { l1: { ...record.l1, releaseTx: event.txHash } } : {}),
      }
    case "depositSeen":
      if (record.phase === "depositSeen") return undefined
      return {
        ...record,
        phase: "depositSeen",
        deposit: event.deposit,
        l1: { releaseTx: record.l1?.releaseTx ?? event.txHash, depositTx: event.txHash },
      }
    case "claimed":
      if (record.phase !== "depositSeen") return undefined
      return { ...record, phase: "claimed", endTime: now }
    case "observed":
      if (!BEFORE_RELEASE.has(record.phase)) return undefined
      return {
        ...record,
        observed: {
          at: now,
          maxDeposit: event.limits.maxDeposit,
          maxRedeem: event.limits.maxRedeem,
        },
      }
    case "scanned":
      if (record.phase === "depositSeen") return undefined
      if (record.scannedTo !== undefined && event.to <= record.scannedTo) return undefined
      return { ...record, scannedTo: event.to }
    case "failed":
      if (!BEFORE_RELEASE.has(record.phase)) return undefined
      return { ...record, phase: "failed", failure: event.failure, endTime: now }
    case "recovered":
      if (!BEFORE_RELEASE.has(record.phase)) return undefined
      return {
        ...record,
        phase: "recovered",
        recoveredTo: event.to,
        l1: { ...record.l1, recoveryTx: event.txHash },
        endTime: now,
      }
  }
}
