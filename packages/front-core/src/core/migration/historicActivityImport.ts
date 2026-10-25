/**
 * The account's activity from the wallet databases this browser kept for retired rollups, carried into
 * the active rollup's stores: its transaction rows, and its deposit and withdrawal records that settled
 * there. A retired rollup's row can never progress here, so an unfinished one lands failed, and a
 * deposit or withdrawal still moving there stays, for the upgrade to report. Every record keeps, or
 * takes, its retired network's id, so the active network's reconcilers leave it alone; a deposit or
 * withdrawal whose network cannot be told stays too. Runs once per account: the writes run while no
 * account switch may commit, each must reach storage, and only then is the marker written, so a read
 * that could not see every other database, or a write that failed, leaves no marker and the next boot
 * tries again.
 */
import { ACCOUNT_STORAGE_KEY, TRANSACTIONS_STORAGE_KEY } from "../storages/constants"
import type { TransactionStorage } from "../storages/TransactionStorage"
import type { Transaction } from "../../types/transactions"
import {
  KEY_SIPA_DEPOSITS,
  type SIPADepositRecord,
  type SIPADepositStore,
} from "../services/deposits/SIPADepositStore"
import { WITHDRAWAL_TERMINAL_PHASES, type WithdrawalRecord } from "../services/bridge/types"
import { KEY_WITHDRAWALS, type WithdrawalStorage } from "../services/bridge/WithdrawalStorage"
import {
  TRANSFER_SCAN_CURSOR_PREFIX,
  transferScanNetworkOf,
} from "../services/transactions/TransferEventScanner"
import {
  fileHistoricDeposits,
  fileHistoricWithdrawals,
  isSipaDepositRecord,
  isWithdrawalRecord,
  markedPass,
  type MarkedPass,
} from "./historicFiling"
import { logger } from "src/utils/logger"

export const HISTORIC_ACTIVITY_IMPORTED_KEY = "@obsidion/historic-activity/imported/v1"

const LOG_PREFIX = "[historicActivity]"

/** This account's part of one retired rollup's database. */
export interface RetiredDatabase {
  /** The rollup version the database is named for. */
  version: string
  get(key: string): string | undefined
  /** This account's keys under `prefix`. */
  keys(prefix: string): string[]
}

export interface HistoricActivityImportDeps extends Pick<MarkedPass, "storage" | "holdSession"> {
  /** `read` over each retired rollup's database; rejects when one could not be read. */
  readOtherDatabases<T>(read: (db: RetiredDatabase) => T): Promise<T[]>
  transactions: Pick<TransactionStorage, "importHistoricRows">
  sipaDeposits: Pick<SIPADepositStore, "load" | "get" | "create">
  withdrawals: Pick<WithdrawalStorage, "load" | "get" | "getByL2TxHash" | "create">
}

export interface HistoricActivityImported {
  databases: number
  transactions: number
  deposits: number
  withdrawals: number
  /** Settled deposits and withdrawals left behind because nothing told their network. */
  unstamped: number
}

/** This account's part of one retired database, each record stamped with the network it names. */
interface Snapshot {
  version: string
  rows: Transaction[]
  deposits: SIPADepositRecord[]
  withdrawals: WithdrawalRecord[]
}

/** Imports once per account; null when already done. */
export async function importHistoricActivity(
  deps: HistoricActivityImportDeps,
): Promise<HistoricActivityImported | null> {
  const result = await markedPass(
    { ...deps, key: HISTORIC_ACTIVITY_IMPORTED_KEY },
    () => deps.readOtherDatabases(snapshotOf),
    async (snapshots) => {
      const value: HistoricActivityImported = {
        databases: snapshots.length,
        transactions: 0,
        deposits: 0,
        withdrawals: 0,
        unstamped: 0,
      }
      for (const snapshot of snapshots) {
        value.transactions += await deps.transactions.importHistoricRows(snapshot.rows)
        const deposits = await fileHistoricDeposits(deps.sipaDeposits, snapshot.deposits)
        const withdrawals = await fileHistoricWithdrawals(
          deps.withdrawals,
          snapshot.withdrawals.filter((record) => WITHDRAWAL_TERMINAL_PHASES.has(record.phase)),
        )
        value.deposits += deposits.created
        value.withdrawals += withdrawals.created.length
        value.unstamped += deposits.unstamped + withdrawals.unstamped
      }
      return { value, marker: { databases: snapshots.map((s) => s.version) } }
    },
  )
  if (result) {
    logger.info(
      `${LOG_PREFIX} ${result.databases} database(s): ${result.transactions} rows, ${result.deposits} deposits, ` +
        `${result.withdrawals} withdrawals; ${result.unstamped} without a network`,
    )
  }
  return result
}

function snapshotOf(db: RetiredDatabase): Snapshot {
  const label = `wallet_${db.version}`
  const rows = transactionRows(db, label)
  const deposits = parseRecords(db.get(KEY_SIPA_DEPOSITS), label).filter(isSipaDepositRecord)
  const withdrawals = parseRecords(db.get(KEY_WITHDRAWALS), label).filter(isWithdrawalRecord)
  // The network the account scanned or recorded there, when exactly one is named.
  const networks = new Set<string>()
  for (const key of db.keys(TRANSFER_SCAN_CURSOR_PREFIX)) {
    const id = transferScanNetworkOf(key)
    if (id) networks.add(id)
  }
  for (const r of [...rows, ...deposits, ...withdrawals]) if (r.networkId) networks.add(r.networkId)
  if (networks.size > 1) {
    logger.warn(
      `${LOG_PREFIX} ${label} names ${networks.size} networks; its unstamped records stay`,
    )
  }
  const [networkId] = networks.size === 1 ? networks : []
  const stamp = <T extends { networkId?: string }>(record: T): T => ({
    ...record,
    networkId: record.networkId ?? networkId,
  })
  return {
    version: db.version,
    rows: rows.map(stamp),
    deposits: deposits.map(stamp),
    withdrawals: withdrawals.map(stamp),
  }
}

/** The database's transaction list; a database no build split yet still holds it on the account blob. */
function transactionRows(db: RetiredDatabase, label: string): Transaction[] {
  const own = db.get(TRANSACTIONS_STORAGE_KEY)
  if (own !== undefined) return parseList<Transaction>(own, label)
  const account = parseJson(db.get(ACCOUNT_STORAGE_KEY), label)
  const legacy = isRecord(account)
    ? (account as { transactions?: unknown }).transactions
    : undefined
  return Array.isArray(legacy) ? (legacy.filter(isRecord) as Transaction[]) : []
}

const isRecord = (value: unknown): value is object => typeof value === "object" && value !== null

function parseJson(raw: string | undefined, label: string): unknown {
  if (raw === undefined) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    logger.warn(`${LOG_PREFIX} ${label} holds a malformed value; skipped`)
    return undefined
  }
}

function parseList<T>(raw: string | undefined, label: string): T[] {
  const parsed = parseJson(raw, label)
  return Array.isArray(parsed) ? (parsed.filter(isRecord) as T[]) : []
}

function parseRecords(raw: string | undefined, label: string): unknown[] {
  const parsed = parseJson(raw, label)
  return isRecord(parsed) && !Array.isArray(parsed) ? Object.values(parsed) : []
}
