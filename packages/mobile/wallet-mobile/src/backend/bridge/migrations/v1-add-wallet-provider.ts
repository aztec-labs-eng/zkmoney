/**
 * bridge.migration.v1 — Backfill `walletProvider` on legacy DepositRecord
 * and WithdrawalRecord rows.
 *
 * Runs once at startup, before WithdrawalTrackingService.resumeAll() and
 * before BridgeActivityFeed reads any records. Operates on the raw JSON
 * blobs in storage rather than going through the in-memory stores so we
 * don't re-load + re-persist via the listChanged loop on every record.
 *
 * Backfill rules:
 *   - DepositRecord: walletProvider = walletProviderSlugByName(record.walletName)
 *     (DepositRecord carries `walletName` not `walletId`, so name-keyed
 *     lookup is the only option.)
 *   - WithdrawalRecord: walletProvider = "unknown" (no provider context was
 *     captured during withdraw; later WC links promote these via the
 *     thread-upgrade rule in LinkedWalletStorage.upsert callers.)
 *
 * Idempotent: skips records that already have a `walletProvider`. Safe to
 * re-run on a partial migration. The completion flag is set after the
 * blob writes succeed; a crash before flag-set leaves the migration to
 * re-run on the next launch (records that were already mutated will skip).
 */

import type { IStorageAdapter } from "@obsidion/front-core"
import { walletProviderSlugByName, UNKNOWN_PROVIDER_SLUG } from "../../../wallet/wallets"
import type { DepositRecord } from "../../deposits/DepositStore"
import type { WithdrawalRecord } from "../types"

const KEY_DEPOSITS = "@obsidion/deposits/records"
const KEY_WITHDRAWALS = "@obsidion/withdrawals/records"
export const BRIDGE_MIGRATION_V1_FLAG_KEY = "@obsidion/migrations/bridge.migration.v1"

export interface BridgeMigrationV1Result {
  ranThisLaunch: boolean
  depositsMutated: number
  withdrawalsMutated: number
}

interface MigrationPassResult {
  ok: boolean
  mutated: number
}

export async function runBridgeMigrationV1(
  storage: IStorageAdapter,
): Promise<BridgeMigrationV1Result> {
  const flag = await storage.getItem(BRIDGE_MIGRATION_V1_FLAG_KEY)
  if (flag === "true") {
    return { ranThisLaunch: false, depositsMutated: 0, withdrawalsMutated: 0 }
  }

  const start = Date.now()
  const deposits = await migrateDeposits(storage)
  const withdrawals = await migrateWithdrawals(storage)

  if (!deposits.ok || !withdrawals.ok) {
    const elapsed = Date.now() - start
    console.warn(
      `[bridge.migration.v1] incomplete: deposits=${deposits.mutated} withdrawals=${withdrawals.mutated} elapsed=${elapsed}ms`,
    )
    return {
      ranThisLaunch: true,
      depositsMutated: deposits.mutated,
      withdrawalsMutated: withdrawals.mutated,
    }
  }

  await storage.setItem(BRIDGE_MIGRATION_V1_FLAG_KEY, "true")

  const elapsed = Date.now() - start
  console.log(
    `[bridge.migration.v1] complete: deposits=${deposits.mutated} withdrawals=${withdrawals.mutated} elapsed=${elapsed}ms`,
  )

  return {
    ranThisLaunch: true,
    depositsMutated: deposits.mutated,
    withdrawalsMutated: withdrawals.mutated,
  }
}

async function migrateDeposits(storage: IStorageAdapter): Promise<MigrationPassResult> {
  try {
    const parsed = await readRecordBlob<DepositRecord>(storage, KEY_DEPOSITS)
    if (!parsed) return { ok: true, mutated: 0 }

    let mutated = 0
    for (const record of Object.values(parsed)) {
      if (!record.walletProvider) {
        record.walletProvider = walletProviderSlugByName(record.walletName)
        mutated++
      }
    }
    if (mutated > 0) {
      await storage.setItem(KEY_DEPOSITS, JSON.stringify(parsed))
    }
    return { ok: true, mutated }
  } catch (err) {
    console.warn("[bridge.migration.v1] deposit migration failed:", err)
    return { ok: false, mutated: 0 }
  }
}

async function migrateWithdrawals(storage: IStorageAdapter): Promise<MigrationPassResult> {
  try {
    const parsed = await readRecordBlob<WithdrawalRecord>(storage, KEY_WITHDRAWALS)
    if (!parsed) return { ok: true, mutated: 0 }

    let mutated = 0
    for (const record of Object.values(parsed)) {
      if (!record.walletProvider) {
        record.walletProvider = UNKNOWN_PROVIDER_SLUG
        mutated++
      }
    }
    if (mutated > 0) {
      await storage.setItem(KEY_WITHDRAWALS, JSON.stringify(parsed))
    }
    return { ok: true, mutated }
  } catch (err) {
    console.warn("[bridge.migration.v1] withdrawal migration failed:", err)
    return { ok: false, mutated: 0 }
  }
}

async function readRecordBlob<TRecord extends object>(
  storage: IStorageAdapter,
  storageKey: string,
): Promise<Record<string, TRecord> | null> {
  const raw = await storage.getItem(storageKey)
  if (!raw) return null

  const parsed = JSON.parse(raw) as unknown
  if (!isRecordBlob(parsed)) {
    throw new Error(`${storageKey} must be a JSON object`)
  }
  return parsed as Record<string, TRecord>
}

function isRecordBlob(value: unknown): value is Record<string, Record<string, unknown>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  return Object.values(value).every(
    (record) => !!record && typeof record === "object" && !Array.isArray(record),
  )
}
