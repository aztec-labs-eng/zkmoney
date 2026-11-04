import type { VaultLimits, VaultMoveQuote } from "@obsidion/sdk"
import type { Hash, Hex } from "viem"
import type { Failure } from "./errors"

export type PositionDirection = "in" | "out"

/**
 * `burning`: the burn's withdrawal record exists and its burn is not yet mined. `burned`: mined.
 * `released`: the release ran the route. `depositSeen`: the route's portal deposit is on L1.
 * `claimed` and `failed` are terminal.
 */
export type PositionMovePhase =
  | "burning"
  | "burned"
  | "released"
  | "depositSeen"
  | "claimed"
  | "failed"

/** One vault move: a burn to the deployment's `MultiStepExecutor`, keyed by its withdrawal's id. */
export interface PositionMoveRecord {
  id: string
  /** The position's feature. */
  featureId: string
  direction: PositionDirection
  /** What left the source: Main's token moving in, shares moving out. */
  amount: bigint
  /** Absent on a move replayed from chain, which keeps no quote. */
  quote?: VaultMoveQuote
  route: { steps: string[]; payloadBytes: number }
  /** With the master secret, derives the deposit's claim secret and the recovery salt. */
  nonce: Hex
  /** What the route's portal deposit commits to. */
  recipientCommitment: Hex
  /** The L1 block the deposit is searched from. */
  scanFrom: bigint
  phase: PositionMovePhase
  startTime: number
  endTime?: number
  /** The vault's limits, read while the release waits. */
  observed?: { at: number; vault: VaultLimits }
  l1?: { releaseTx?: Hash; depositTx?: Hash }
  deposit?: { inboxIndex: bigint; amount: bigint; messageKey: Hex }
  failure?: Failure
  /** The burn's L2 tx, on a move rebuilt from the burn's recovery events. */
  replayedFrom?: string
}

/** The phases a replay finds a move in: its deposit made, or not yet. */
export type ReplayedPhase = Extract<PositionMovePhase, "released" | "depositSeen">

export type PositionMoveEvent =
  | { type: "built"; record: Omit<PositionMoveRecord, "phase" | "startTime"> }
  | {
      type: "replayed"
      record: Omit<PositionMoveRecord, "phase" | "replayedFrom"> & {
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
  | { type: "observed"; vault: VaultLimits }
  | { type: "failed"; failure: Failure }

const TERMINAL: ReadonlySet<PositionMovePhase> = new Set(["claimed", "failed"])
const BEFORE_RELEASE: ReadonlySet<PositionMovePhase> = new Set(["burning", "burned"])

export const isPositionMoveSettled = (record: Pick<PositionMoveRecord, "phase">) =>
  TERMINAL.has(record.phase)

/**
 * The one place a move record changes; `undefined` leaves it as it is. `built` and `replayed`
 * alone create one. Terminal phases take nothing. Only a move not yet released can fail: after the release its funds
 * sit in the destination portal, and only their claim remains.
 */
export function positionMoveTransition(
  record: PositionMoveRecord | undefined,
  event: PositionMoveEvent,
  now: number,
): PositionMoveRecord | undefined {
  if (event.type === "built") {
    return record ? undefined : { ...event.record, phase: "burning", startTime: now }
  }
  if (event.type === "replayed") return record ? undefined : event.record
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
      return { ...record, observed: { at: now, vault: event.vault } }
    case "failed":
      if (!BEFORE_RELEASE.has(record.phase)) return undefined
      return { ...record, phase: "failed", failure: event.failure, endTime: now }
  }
}
