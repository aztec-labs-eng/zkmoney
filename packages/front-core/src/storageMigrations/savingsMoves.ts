/**
 * Storage migration: the Savings moves older builds kept under `acct/savingsMoves` and in a
 * `RecordStorage` blob before it. A move of this rollup is not read: the replay rebuilds it from the
 * chain, as on a fresh device. A retired rollup's move is carried, since nothing on this rollup's
 * chain rebuilds it and an unfinished one marks funds the old version still holds: the historic import
 * reads it from a retired database once, and the moves store's first open converts those an older
 * build's import already carried into the active database. The old keys stay, so a rollback still
 * finds its moves. Remove when no supported build older than the one that writes `acct/moves` v1
 * remains and the rollup migration (ZKM-1625) reads no retired database.
 */
import { bestEffortSync, WalletError } from "@obsidion/core/errors"
import type { Address, Hex } from "viem"
import type { WithdrawalRecord } from "../core/services/bridge/types"
import {
  withdrawalMessageFacts,
  type WithdrawalMessageFields,
} from "../engine/withdrawals/withdrawalMessage"
import type { Database } from "../engine/store/database"
import type { MovePhase, MoveQuote, MoveRecord } from "../engine/moves/moveTransition"
import { decodeRecord } from "../engine/store/persistentStore"
import { decodeWithdrawal } from "./withdrawalMessages"
import { logger } from "../utils/logger"

const SAVINGS_MOVES = "acct/savingsMoves"
const SAVINGS_MOVES_BLOB = "@obsidion/savings/moves"
const WITHDRAWALS = "acct/withdrawals"

/** The fields of an older build's Savings move a conversion reads. */
export interface SavedSavingsMove {
  direction: "in" | "out"
  /** The burn's withdrawal record, and the old store's key. */
  withdrawalLocalId: string
  escrow: Address
  nonce: Hex
  recipientCommitment: Hex
  amount: string
  /** The quote's DAI: what the burn was worth, and what the move lands. */
  value?: string
  net?: string
  depositScanFloor?: string
  depositScanFrom?: string
  deposit?: { inboxIndex: string; amount: string; claimed: boolean; at?: number; txHash?: Hex }
  /** The vault's own figures from the escrow run. */
  vault?: { assets: string }
  recovered?: { to: Address; txHashes: Hex[] }
  factory?: Address
  startTime: number
  endTime?: number
  /** Carried from a retired rollup's database, where the record ended. */
  retired?: true
}

/** The Sky holding a retired move counts in: its id, and the factory its moves' escrows use. */
export interface SkyHoldingRef {
  id: string
  factory: Address
}

/** The burn fields a conversion reads. */
export type SavedBurn = Pick<
  WithdrawalRecord,
  "phase" | "skyMove" | "failure" | "rawAmount" | "relayerTip" | "withdrawalFee"
> &
  WithdrawalMessageFields

/**
 * Why a saved move was not converted. Each is logged. `damaged` does not read as a move;
 * `malformed` does, and holds a figure or field that does not.
 */
export type SkippedMove = "damaged" | "malformed" | "noSkyMeta"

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
    return undefined // the decode boundary: a damaged move is skipped and counted
  }
}

/**
 * A database's Savings moves: the store's records, then the blob's it lacks. A move that does not
 * read is counted in `damaged` and skipped, so one damaged move never stops the rest.
 */
export function savedSavingsMoves(db: {
  get(key: string): string | null | undefined
  keys(prefix: string): string[]
}): { moves: SavedSavingsMove[]; damaged: number } {
  const out = new Map<string, SavedSavingsMove>()
  let damaged = 0
  const keep = (record: unknown) => {
    if (!isSaved(record)) damaged++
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
  else if (typeof blob === "string") damaged++
  return { moves: [...out.values()], damaged }
}

/** A retired database's Savings moves; a damaged one is logged and skipped. */
export function retiredSavingsMoves(db: {
  get(key: string): string | null | undefined
  keys(prefix: string): string[]
}): SavedSavingsMove[] {
  const { moves, damaged } = savedSavingsMoves(db)
  if (damaged) logger.warn(`[savingsMoves] a retired database holds ${damaged} damaged move(s)`)
  return moves
}

/** The phase a retired move ended in: one that never settled is `migrated`. */
function phaseOf(move: SavedSavingsMove, burn: SavedBurn | undefined): MovePhase {
  if (move.deposit?.claimed) return "claimed"
  if (move.recovered) return "recovered"
  if (burn?.phase === "failed") return "failed"
  return "migrated"
}

/**
 * The quote an older build's figures stand for, as the Sky rail quotes: moving out, the shares the
 * net is worth at the quote's rate are routed, and the rest tip. An older build kept no share figure
 * moving in, which no reader of a move in's quote needs.
 */
function quoteOf(move: SavedSavingsMove, burn: SavedBurn | undefined): MoveQuote | undefined {
  const floors = { conversionMinOut: 0n, minOut: 0n }
  const shares = move.deposit ? BigInt(move.deposit.amount) : 0n
  if (move.value === undefined || move.net === undefined) {
    // A move in rebuilt from its burn kept no quote: it put in the burn less its two tips. An
    // older build counted the executor's fee in that cost, and the figure stays as it showed it.
    if (move.direction !== "in" || !burn?.rawAmount || burn.relayerTip === undefined)
      return undefined
    if (!burn.skyMove) return undefined
    const relayerTip = BigInt(burn.relayerTip) + BigInt(burn.skyMove.relayerTip)
    const put = BigInt(burn.rawAmount) - relayerTip
    if (put <= 0n) return undefined
    const figures = { routed: put, relayerTip, conversionOut: put, expectedOut: shares }
    return { ...floors, withdrawalFee: 0n, ...figures }
  }
  const [amount, value, net] = [BigInt(move.amount), BigInt(move.value), BigInt(move.net)]
  if (move.direction === "in") {
    const tips = BigInt(burn?.relayerTip ?? 0) + BigInt(burn?.skyMove?.relayerTip ?? 0)
    const fee = { withdrawalFee: BigInt(burn?.withdrawalFee ?? 0) }
    const figures = { routed: net, relayerTip: tips, conversionOut: net, expectedOut: shares }
    return { ...floors, ...fee, ...figures }
  }
  const routed = value > 0n ? (amount * net) / value : 0n
  const figures = { routed, relayerTip: amount - routed, conversionOut: net, expectedOut: value }
  return { ...floors, withdrawalFee: 0n, ...figures }
}

/**
 * A retired rollup's saved move as the moves store keeps it, under its burn's id, in the phase its
 * record and burn show. The vault's figure is its cost. A move whose burn is no Sky burn is skipped,
 * and so is a move that holds a figure or field that does not read; the log names it and why.
 */
export function savedMoveRecord(
  move: SavedSavingsMove,
  burn: SavedBurn | undefined,
  sky: SkyHoldingRef,
): MoveRecord | SkippedMove {
  // The decode boundary: one move's bad figure never stops the rest.
  return bestEffortSync<MoveRecord | SkippedMove>(
    "unknown",
    () => {
      try {
        return placedMoveRecord(move, burn, sky)
      } catch (error) {
        throw new WalletError("unknown", move.withdrawalLocalId, { cause: error })
      }
    },
    "malformed",
  )
}

function placedMoveRecord(
  move: SavedSavingsMove,
  burn: SavedBurn | undefined,
  sky: SkyHoldingRef,
): MoveRecord | SkippedMove {
  // Settling reads the chain by these: a move without one would fail its pass, every pass.
  const named = [move.escrow, move.nonce, move.recipientCommitment]
  if (!named.every((field) => typeof field === "string")) {
    logger.warn(`[savingsMoves] saved move ${move.withdrawalLocalId} lacks a field settling reads`)
    return "malformed"
  }
  const meta = burn?.skyMove
  if (!meta) return "noSkyMeta"
  const factory = move.factory ?? meta.factory ?? sky.factory
  const { deposit } = move
  const phase = phaseOf(move, burn)
  const quote = quoteOf(move, burn)
  const scanFrom = move.depositScanFloor ?? meta.depositScanFrom ?? move.depositScanFrom ?? "0"
  const message = burn && withdrawalMessageFacts(burn)
  const l1 = {
    ...(message?.l1TxHash ? { releaseTx: message.l1TxHash } : {}),
    ...(deposit?.txHash ? { depositTx: deposit.txHash } : {}),
    ...(move.recovered?.txHashes[0] ? { recoveryTx: move.recovered.txHashes[0] } : {}),
  }
  return {
    id: move.withdrawalLocalId,
    holdingId: sky.id,
    rail: "skyEscrow",
    // A retired move never runs here, so its tip is never paid.
    escrow: { factory, address: move.escrow, tip: BigInt(meta.relayerTip ?? 0) },
    direction: move.direction,
    amount: BigInt(move.amount),
    ...(quote ? { quote } : {}),
    withdrawalLocalId: move.withdrawalLocalId,
    ...(message?.withdrawalId ? { withdrawalId: message.withdrawalId } : {}),
    nonce: move.nonce,
    recipientCommitment: move.recipientCommitment,
    scanFrom: BigInt(scanFrom),
    phase,
    startTime: move.startTime,
    ...(move.endTime === undefined ? {} : { endTime: move.endTime }),
    ...(Object.keys(l1).length ? { l1 } : {}),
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
    ...(move.recovered ? { recoveredTo: move.recovered.to } : {}),
    ...(phase === "failed" ? { failure: burn?.failure ?? { code: "withdrawal.failed" } } : {}),
  }
}

/**
 * The retired moves an older build's historic import carried into the active database, as move
 * records, each burn read from its withdrawal record. The database's other moves are left to the
 * replay. Every move skipped is logged with its reason. With retired moves and no Sky holding to
 * count them in, it throws, so the store's open fails and the next open converts them. Undefined
 * when the database holds no saved move.
 */
export async function convertRetiredMoves(
  db: Pick<Database, "range" | "getMany">,
  sky: () => Promise<SkyHoldingRef | undefined>,
): Promise<{ records: MoveRecord[]; skipped: Record<SkippedMove, number> } | undefined> {
  const [stored, [blob]] = await Promise.all([
    db.range(`${SAVINGS_MOVES}/`),
    db.getMany([SAVINGS_MOVES_BLOB]),
  ])
  if (stored.length === 0 && blob === undefined) return undefined
  const values = new Map<string, string>(stored)
  const saved = savedSavingsMoves({
    get: (key) => (key === SAVINGS_MOVES_BLOB ? blob : values.get(key)),
    keys: () => [...values.keys()],
  })
  const moves = saved.moves.filter((move) => move.retired)
  const skipped: Record<SkippedMove, number> = {
    damaged: saved.damaged,
    malformed: 0,
    noSkyMeta: 0,
  }
  const records: MoveRecord[] = []
  const holding = moves.length ? await sky() : undefined
  if (moves.length && !holding)
    throw new WalletError(
      "holding.noRoute",
      `${moves.length} retired Savings move(s), no Sky holding`,
    )
  if (holding) {
    const burns = await db.getMany(
      moves.map((m) => `${WITHDRAWALS}/${m.withdrawalLocalId.toLowerCase()}`),
    )
    for (const [i, move] of moves.entries()) {
      const raw = burns[i]
      const burn = raw === undefined ? undefined : (parsed(raw, decodeWithdrawal) as SavedBurn)
      const record = savedMoveRecord(move, burn, holding)
      if (typeof record === "string") skipped[record]++
      else records.push(record)
    }
  }
  for (const [reason, count] of Object.entries(skipped))
    if (count) logger.warn(`[savingsMoves] skipped ${count} saved move(s): ${reason}`)
  return { records, skipped }
}
