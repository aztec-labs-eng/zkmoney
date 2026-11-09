/**
 * Storage migration: the Savings moves older builds kept under `acct/savingsMoves` and in a
 * `RecordStorage` blob before it. The active database drops them when the moves store first opens,
 * and its replay rebuilds them from the chain. A retired rollup's database is read once, by the
 * historic import, which carries each move into the moves store as `migrated`. Remove when no
 * supported build older than the one that writes `acct/moves` v1 remains and the rollup migration
 * (ZKM-1625) reads no retired database.
 */
import type { Address, Hex } from "viem"
import type { WithdrawalRecord } from "../core/services/bridge/types"
import type { Database, Write } from "../engine/database"
import type { MovePhase, MoveRecord } from "../engine/moveTransition"
import { decodeRecord } from "../engine/persistentStore"
import { logger } from "../utils/logger"

const SAVINGS_MOVES = "acct/savingsMoves"
const SAVINGS_MOVES_META = "acct/meta/savingsMoves"
const SAVINGS_MOVES_BLOB = "@obsidion/savings/moves"

/** The fields of an older build's Savings move the import reads. */
export interface SavedSavingsMove {
  direction: "in" | "out"
  /** The burn's withdrawal record, and the old store's key. */
  withdrawalLocalId: string
  escrow: Address
  nonce: Hex
  recipientCommitment: Hex
  amount: string
  depositScanFloor?: string
  depositScanFrom?: string
  deposit?: { inboxIndex: string; amount: string; claimed: boolean; at?: number }
  /** The vault's own figures from the escrow run. */
  vault?: { assets: string }
  recovered?: { to: Address; txHashes: Hex[] }
  factory?: Address
  startTime: number
  endTime?: number
}

/** Stages the removal of every key the active database's Savings moves were saved under. */
export async function dropSavingsMoves(db: Pick<Database, "range">, w: Write): Promise<void> {
  for (const prefix of [`${SAVINGS_MOVES}/`, `${SAVINGS_MOVES}.i/`])
    for (const [key] of await db.range(prefix)) w.remove(key)
  for (const key of [SAVINGS_MOVES_META, `${SAVINGS_MOVES_META}.build`, SAVINGS_MOVES_BLOB])
    w.remove(key)
}

const isSaved = (value: unknown): value is SavedSavingsMove => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.withdrawalLocalId === "string" &&
    (v.direction === "in" || v.direction === "out") &&
    typeof v.amount === "string" &&
    typeof v.startTime === "number" &&
    Number.isFinite(v.startTime)
  )
}

function parsed(raw: string, decode: (raw: string) => unknown): unknown {
  try {
    return decode(raw)
  } catch {
    return undefined // the decode boundary: a retired database's damaged move is skipped
  }
}

/**
 * A retired database's Savings moves: the store's records, then the blob's it lacks. A move that
 * does not read is skipped, so one damaged move never stops an import.
 */
export function retiredSavingsMoves(db: {
  get(key: string): string | null | undefined
  keys(prefix: string): string[]
}): SavedSavingsMove[] {
  const out = new Map<string, SavedSavingsMove>()
  let skipped = 0
  const keep = (record: unknown) => {
    if (!isSaved(record)) skipped++
    else if (!out.has(record.withdrawalLocalId.toLowerCase()))
      out.set(record.withdrawalLocalId.toLowerCase(), record)
  }
  for (const key of db.keys(`${SAVINGS_MOVES}/`)) {
    const raw = db.get(key)
    if (typeof raw === "string") keep(parsed(raw, decodeRecord))
  }
  const blob = db.get(SAVINGS_MOVES_BLOB)
  const moves = typeof blob === "string" ? parsed(blob, JSON.parse) : undefined
  if (moves && typeof moves === "object" && !Array.isArray(moves))
    for (const move of Object.values(moves)) keep(move)
  if (skipped) logger.warn(`[savingsMoves] a retired database holds ${skipped} damaged move(s)`)
  return [...out.values()]
}

/**
 * A retired move as the moves store keeps it, under `id`, its burn's record here. Its claim is
 * read from the old record alone: the deposit's message key was never kept. The vault's figure is
 * its cost; a move without one leaves Earned unknown. Undefined when the burn was not a Sky move.
 */
export function retiredMoveRecord(
  move: SavedSavingsMove,
  burn: Pick<WithdrawalRecord, "phase" | "skyMove" | "withdrawalId">,
  id: string,
  holdingId: string,
): MoveRecord | undefined {
  const sky = burn.skyMove
  if (!sky) return undefined
  const { deposit } = move
  const phase: MovePhase = deposit?.claimed
    ? "claimed"
    : move.recovered
    ? "recovered"
    : burn.phase === "failed"
    ? "failed"
    : "burned"
  return {
    id,
    holdingId,
    rail: "skyEscrow",
    escrow: {
      factory: move.factory ?? sky.factory,
      address: move.escrow,
      tip: BigInt(sky.relayerTip),
    },
    direction: move.direction,
    amount: BigInt(move.amount),
    withdrawalLocalId: id,
    ...(burn.withdrawalId ? { withdrawalId: burn.withdrawalId } : {}),
    nonce: move.nonce,
    recipientCommitment: move.recipientCommitment,
    scanFrom: BigInt(move.depositScanFloor ?? move.depositScanFrom ?? 0),
    phase,
    startTime: move.startTime,
    ...(move.endTime === undefined ? {} : { endTime: move.endTime }),
    ...(deposit
      ? {
          deposit: {
            inboxIndex: BigInt(deposit.inboxIndex),
            amount: BigInt(deposit.amount),
            at: deposit.at ?? move.endTime ?? move.startTime,
          },
        }
      : {}),
    ...(move.vault ? { assets: BigInt(move.vault.assets) } : {}),
    ...(move.recovered
      ? { recoveredTo: move.recovered.to, l1: { recoveryTx: move.recovered.txHashes[0] } }
      : {}),
  }
}
