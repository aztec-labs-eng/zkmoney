import type { IStorageAdapter } from "../storages/adapter"
import { storedTransfers, untagged, type Transfers } from "../../engine/transfers/transfers"
import { isValidContact, storedContacts, tagVouched } from "../../engine/contacts/contacts"
import type { Transaction } from "../../types/transactions"
import {
  isSettledSipaPhase,
  storedSipaDeposits,
  type SipaDeposit,
  type SipaDepositFields,
  type SipaDeposits,
} from "../../engine/deposits/sipaDeposits"
import { WITHDRAWAL_TERMINAL_PHASES, type WithdrawalRecord } from "../services/bridge/types"
import { storedWithdrawals, type Withdrawals } from "../../engine/withdrawals/withdrawals"
import type { MoveStore } from "../../engine/moves/moves"
import {
  retiredSavingsMoves,
  savedMoveRecord,
  type SavedSavingsMove,
  type SkyHoldingRef,
} from "../../storageMigrations/savingsMoves"
import { scannedNetworks } from "../../engine/transfers/transferEvents"
import { logger } from "../../utils/logger"
import { WalletError } from "../../engine/errors"

export const HISTORIC_ACTIVITY_IMPORTED_KEY = "@obsidion/historic-activity/imported/v2"

const LOG_PREFIX = "[historicActivity]"

export interface RetiredDatabase {
  version: string
  get(key: string): string | undefined
  keys(prefix: string): string[]
  partial?: boolean
}

export function retiredDatabaseOf(
  version: string,
  entries: Readonly<Record<string, string>>,
  partial?: boolean,
): RetiredDatabase {
  const items = new Map(Object.entries(entries))
  return {
    version,
    partial,
    get: (key) => items.get(key),
    keys: (prefix) => [...items.keys()].filter((key) => key.startsWith(prefix)),
  }
}

export interface HistoricActivityImportDeps {
  // eslint-disable-next-line local/legacy-store -- ZKM-1625
  storage: IStorageAdapter
  key?: string
  readOtherDatabases<T>(read: (db: RetiredDatabase) => T): Promise<T[]>
  transactions: Pick<Transfers, "importHistoricRows">
  sipaDeposits: Pick<SipaDeposits, "adopt">
  withdrawals: Pick<Withdrawals, "ready" | "adopt">
  moves: Pick<MoveStore, "ready" | "apply">
  skyHolding?: SkyHoldingRef
  now: () => number
  ownsStorage?: () => boolean
  holdSession?: <T>(fn: () => Promise<T>) => Promise<T>
}

export interface HistoricActivityImported {
  databases: number
  transactions: number
  deposits: number
  withdrawals: number
  savingsMoves: number
  unstamped: number
}

interface Snapshot {
  version: string
  networkId: string | undefined
  rows: Transaction[]
  deposits: SipaDeposit[]
  withdrawals: WithdrawalRecord[]
  savingsMoves: SavedSavingsMove[]
  partial?: boolean
}

export async function importHistoricActivity(
  deps: HistoricActivityImportDeps,
): Promise<HistoricActivityImported | null> {
  const key = deps.key ?? HISTORIC_ACTIVITY_IMPORTED_KEY
  if ((await deps.storage.getItem(key)) !== null) return null
  const snapshots = await deps.readOtherDatabases(snapshotOf)
  const assertOwner = () => {
    if (deps.ownsStorage && !deps.ownsStorage()) {
      throw new WalletError("account.changed", "the account changed during the import")
    }
  }
  const writes = async (): Promise<HistoricActivityImported> => {
    const result: HistoricActivityImported = {
      databases: snapshots.length,
      transactions: 0,
      deposits: 0,
      withdrawals: 0,
      savingsMoves: 0,
      unstamped: 0,
    }
    assertOwner()
    await Promise.all([deps.withdrawals.ready, deps.moves.ready])
    const skipped = new Map<string, number>()
    for (const snapshot of snapshots) {
      assertOwner()
      result.transactions += await deps.transactions.importHistoricRows(
        snapshot.rows.map((row) => ({ ...row, networkId: row.networkId ?? snapshot.networkId })),
      )
      for (const record of snapshot.deposits) {
        if (!isSettledSipaPhase(record.phase)) continue
        const networkId = record.networkId ?? snapshot.networkId
        if (!networkId) {
          result.unstamped++
          continue
        }
        assertOwner()
        if (await deps.sipaDeposits.adopt({ ...record, networkId })) result.deposits++
      }
      for (const record of snapshot.withdrawals) {
        if (!WITHDRAWAL_TERMINAL_PHASES.has(record.phase)) continue
        const networkId = record.networkId ?? snapshot.networkId
        if (!networkId) {
          result.unstamped++
          continue
        }
        assertOwner()
        const { record: held, adopted } = await deps.withdrawals.adopt({ ...record, networkId })
        if (adopted) result.withdrawals++
        const move = snapshot.savingsMoves.find((m) => m.withdrawalLocalId === record.localId)
        if (!move) continue
        const moved = deps.skyHolding
          ? savedMoveRecord(
              { ...move, withdrawalLocalId: held.localId, retired: true },
              held,
              deps.skyHolding,
            )
          : "noHolding"
        if (typeof moved === "string") {
          skipped.set(moved, (skipped.get(moved) ?? 0) + 1)
          continue
        }
        assertOwner()
        const at = deps.now()
        if (await deps.moves.apply(moved.id, { type: "migrated", record: moved, at }))
          result.savingsMoves++
      }
    }
    assertOwner()
    for (const [reason, count] of skipped)
      logger.warn(`${LOG_PREFIX} skipped ${count} retired Savings move(s): ${reason}`)
    if (skipped.has("noHolding")) {
      logger.warn(`${LOG_PREFIX} no Sky holding; the Savings moves are imported again next boot`)
      return result
    }
    if (snapshots.some((s) => s.partial)) {
      logger.warn(`${LOG_PREFIX} a source read short; the rest is imported again next boot`)
      return result
    }
    await deps.storage.setItem(
      key,
      JSON.stringify({ at: deps.now(), databases: snapshots.map((s) => s.version) }),
    )
    return result
  }
  const result = await (deps.holdSession ? deps.holdSession(writes) : writes())
  logger.info(
    `${LOG_PREFIX} ${result.databases} database(s): ${result.transactions} rows, ${result.deposits} deposits, ` +
      `${result.withdrawals} withdrawals, ${result.savingsMoves} Savings moves; ${result.unstamped} without a network`,
  )
  return result
}

function snapshotOf(db: RetiredDatabase): Snapshot {
  const label = `wallet_${db.version}`
  const rows = withoutClaimedTags(storedTransfers(db) as Transaction[], storedContacts(db))
  const deposits = storedSipaDeposits(db)
  const withdrawals = storedWithdrawals(db)
  const savingsMoves = retiredSavingsMoves(db)
  const networks = scannedNetworks(db)
  for (const r of [...rows, ...deposits, ...withdrawals]) if (r.networkId) networks.add(r.networkId)
  if (networks.size > 1) {
    logger.warn(
      `${LOG_PREFIX} ${label} names ${networks.size} networks; its unstamped records stay`,
    )
  }
  const [networkId] = networks.size === 1 ? networks : []
  return {
    version: db.version,
    networkId,
    rows,
    deposits,
    withdrawals,
    savingsMoves,
    partial: db.partial,
  }
}

function withoutClaimedTags(rows: Transaction[], book: unknown[]): Transaction[] {
  const claimed = book
    .filter(isValidContact)
    .flatMap((e) =>
      e.tag && (e.addressKind ?? "aztec-l2") === "aztec-l2" && !tagVouched(e)
        ? [e.address, ...(e.retiredAddresses ?? [])].map((address) => ({ tag: e.tag!, address }))
        : [],
    )
  return rows.map((row) => claimed.reduce((r, e) => untagged(r, e.tag, e.address) ?? r, row))
}

export function retiredSipaDeposit(db: RetiredDatabase, sipa: string): SipaDepositFields | null {
  const snapshot = snapshotOf(db)
  const record = snapshot.deposits.find((r) => r.sipaAddress.toLowerCase() === sipa.toLowerCase())
  const networkId = record?.networkId ?? snapshot.networkId
  return record && networkId ? { ...record, networkId } : null
}
