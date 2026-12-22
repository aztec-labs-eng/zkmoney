import type { Address, Hash, Hex } from "viem"
import type { Failure } from "../errors"

export type MoveDirection = "in" | "out"

export type MovePhase =
  | "burning"
  | "burned"
  | "released"
  | "depositSeen"
  | "claimed"
  | "failed"
  | "recovered"
  | "migrated"
  | "dropped"

export interface MoveQuote {
  routed: bigint
  relayerTip: bigint
  conversionOut: bigint
  conversionMinOut: bigint
  expectedOut: bigint
  minOut: bigint
  burnOut?: bigint
  out?: { minOut: bigint; conversionMinOut: bigint }
  withdrawalFee: bigint
  feeBeneficiary?: Address
}

export interface MoveEscrow {
  factory: Address
  address: Address
  tip: bigint
}

export interface MoveDeposit {
  inboxIndex: bigint
  amount: bigint
  messageKey?: Hex
  at: number
}

export interface L1Log {
  txHash: Hash
  blockNumber: bigint
  logIndex: number
}

export interface MoveExecutorFields {
  rail: "executor"
  destination: Address
}

export type MoveRailFields = MoveExecutorFields | { rail: "skyEscrow"; escrow: MoveEscrow }

export type MoveRail = MoveRailFields["rail"]

interface MoveFields {
  id: string
  holdingId: string
  direction: MoveDirection
  intoHoldingId?: string
  amount: bigint
  quote?: MoveQuote
  withdrawalLocalId?: string
  withdrawalId?: Hex
  nonce: Hex
  recipientCommitment: Hex
  scanFrom: bigint
  scannedTo?: bigint
  phase: MovePhase
  startTime: number
  endTime?: number
  releasedAt?: number
  releasedIn?: L1Log
  l1?: { releaseTx?: Hash; depositTx?: Hash; recoveryTx?: Hash }
  deposit?: MoveDeposit
  assets?: bigint
  recoveredTo?: Address
  failure?: Failure
  replayedFrom?: string
  rebind?: true
}

export type MoveRecord = MoveRailFields & MoveFields

export const landsIn = (
  move: Pick<MoveRecord, "direction" | "holdingId" | "intoHoldingId">,
): string | undefined =>
  move.intoHoldingId ?? (move.direction === "in" ? move.holdingId : undefined)

export type BuiltMove = MoveRailFields &
  Pick<
    MoveFields,
    | "id"
    | "holdingId"
    | "direction"
    | "intoHoldingId"
    | "amount"
    | "nonce"
    | "recipientCommitment"
    | "scanFrom"
    | "startTime"
  > & { quote: MoveQuote; withdrawalLocalId: string }

export type ReplayedPhase = Extract<MovePhase, "burned" | "released" | "depositSeen" | "recovered">

export type ReplayedMove = MoveRailFields &
  Omit<
    MoveFields,
    "phase" | "quote" | "withdrawalLocalId" | "withdrawalId" | "failure" | "replayedFrom"
  > & { phase: ReplayedPhase; withdrawalId: Hex; replayedFrom: string }

export type MoveEvent =
  | { type: "built"; record: BuiltMove }
  | { type: "replayed"; record: ReplayedMove }
  | { type: "migrated"; record: MoveRecord; at: number }
  | { type: "burnMined" }
  | { type: "released"; txHash?: Hash; assets?: bigint }
  | ({ type: "releaseSeen"; at: number } & L1Log)
  | { type: "rebound"; events: readonly MoveEvent[] }
  | { type: "scanned"; to: bigint }
  | { type: "depositSeen"; txHash: Hash; deposit: MoveDeposit }
  | { type: "claimed"; at: number }
  | { type: "failed"; failure: Failure; at: number }
  | { type: "recovered"; txHash: Hash; to: Address; at: number }
  | { type: "dropped"; at: number }

const TERMINAL: ReadonlySet<MovePhase> = new Set(["claimed", "failed", "recovered", "dropped"])
const BEFORE_RELEASE: ReadonlySet<MovePhase> = new Set(["burning", "burned"])
const ENDED_UNLANDED: ReadonlySet<MovePhase> = new Set(["failed", "dropped"])

export const endedUnlanded = (record: Pick<MoveRecord, "phase">) => ENDED_UNLANDED.has(record.phase)

export const isMoveSettled = (record: Pick<MoveRecord, "phase">) =>
  TERMINAL.has(record.phase) || record.phase === "migrated"

const quoteFigures = (quote: MoveQuote): MoveQuote => ({
  routed: quote.routed,
  relayerTip: quote.relayerTip,
  conversionOut: quote.conversionOut,
  conversionMinOut: quote.conversionMinOut,
  expectedOut: quote.expectedOut,
  minOut: quote.minOut,
  withdrawalFee: quote.withdrawalFee,
  ...(quote.burnOut !== undefined ? { burnOut: quote.burnOut } : {}),
  ...(quote.out
    ? { out: { minOut: quote.out.minOut, conversionMinOut: quote.out.conversionMinOut } }
    : {}),
})

export const sameLog = (a: L1Log, b: L1Log) =>
  a.txHash === b.txHash && a.blockNumber === b.blockNumber && a.logIndex === b.logIndex

export function unboundMove(record: MoveRecord): MoveRecord {
  const { rebind, scannedTo, releasedAt, releasedIn, l1, deposit, assets, endTime, ...burned } =
    record
  return { ...burned, phase: "burned" }
}

export const applyMoveEvents = (record: MoveRecord, events: readonly MoveEvent[]): MoveRecord =>
  events.reduce((move, event) => moveTransition(move, event) ?? move, record)

export function moveTransition(
  record: MoveRecord | undefined,
  event: MoveEvent,
): MoveRecord | undefined {
  if (event.type === "built") {
    if (record) return undefined
    return { ...event.record, quote: quoteFigures(event.record.quote), phase: "burning" }
  }
  if (event.type === "replayed") {
    if (!record) return event.record
    if (!endedUnlanded(record)) return undefined
    const { id, startTime, quote } = record
    return { ...event.record, id, startTime, ...(quote ? { quote } : {}) }
  }
  if (event.type === "rebound") {
    if (!record?.rebind) return undefined
    const read = applyMoveEvents(unboundMove(record), event.events)
    if (!read.releasedIn) return undefined
    const { rebind, ...held } = record
    return read.deposit?.inboxIndex === held.deposit?.inboxIndex ? held : read
  }
  if (event.type === "migrated") {
    if (record) return undefined
    const { quote, ...rest } = event.record
    const moved: MoveRecord = { ...rest, ...(quote ? { quote: quoteFigures(quote) } : {}) }
    return TERMINAL.has(moved.phase) ? moved : { ...moved, phase: "migrated", endTime: event.at }
  }
  if (!record || TERMINAL.has(record.phase)) return undefined
  if (record.phase === "migrated" && event.type !== "recovered") return undefined
  switch (event.type) {
    case "burnMined":
      return record.phase === "burning" ? { ...record, phase: "burned" } : undefined
    case "released":
      if (!BEFORE_RELEASE.has(record.phase)) return undefined
      return {
        ...record,
        phase: "released",
        ...(event.txHash ? { l1: { ...record.l1, releaseTx: event.txHash } } : {}),
        ...(event.assets === undefined ? {} : { assets: event.assets }),
      }
    case "releaseSeen": {
      const { releasedIn } = record
      if (!BEFORE_RELEASE.has(record.phase) || (releasedIn && sameLog(releasedIn, event))) {
        return undefined
      }
      const { txHash, blockNumber, logIndex } = event
      return {
        ...record,
        releasedAt: event.at,
        releasedIn: { txHash, blockNumber, logIndex },
        l1: { ...record.l1, releaseTx: txHash },
      }
    }
    case "scanned":
      if (record.phase === "depositSeen") return undefined
      if (record.scannedTo !== undefined && event.to <= record.scannedTo) return undefined
      return { ...record, scannedTo: event.to }
    case "depositSeen":
      if (record.phase === "depositSeen") return undefined
      return {
        ...record,
        phase: "depositSeen",
        deposit: event.deposit,
        l1: {
          ...record.l1,
          ...(record.rail === "executor" && !record.l1?.releaseTx
            ? { releaseTx: event.txHash }
            : {}),
          depositTx: event.txHash,
        },
      }
    case "claimed":
      if (record.phase !== "depositSeen") return undefined
      return { ...record, phase: "claimed", endTime: event.at }
    case "failed":
      if (!BEFORE_RELEASE.has(record.phase)) return undefined
      return { ...record, phase: "failed", failure: event.failure, endTime: event.at }
    case "recovered":
      if (!BEFORE_RELEASE.has(record.phase) && record.phase !== "migrated") return undefined
      return {
        ...record,
        phase: "recovered",
        recoveredTo: event.to,
        l1: { ...record.l1, recoveryTx: event.txHash },
        endTime: event.at,
      }
    case "dropped":
      if (record.phase !== "burning") return undefined
      return { ...record, phase: "dropped", endTime: event.at }
  }
}

export function burnForMove<R extends { localId: string; l2TxHash?: string }>(
  move: Pick<MoveRecord, "withdrawalLocalId" | "replayedFrom">,
  withdrawals: readonly R[],
): R | undefined {
  const replayed = move.replayedFrom?.toLowerCase()
  return withdrawals.find(
    (r) =>
      r.localId === move.withdrawalLocalId ||
      (replayed !== undefined && r.l2TxHash?.toLowerCase() === replayed),
  )
}
