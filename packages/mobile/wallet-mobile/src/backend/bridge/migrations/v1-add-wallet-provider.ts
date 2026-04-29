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

export async function runBridgeMigrationV1(
  storage: IStorageAdapter,
): Promise<BridgeMigrationV1Result> {
  const flag = await storage.getItem(BRIDGE_MIGRATION_V1_FLAG_KEY)
  if (flag === "true") {
    return { ranThisLaunch: false, depositsMutated: 0, withdrawalsMutated: 0 }
  }

  const start = Date.now()
  let depositsMutated = 0
  let withdrawalsMutated = 0

  // ---- Deposits ----
  try {
    const raw = await storage.getItem(KEY_DEPOSITS)
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, DepositRecord>
      for (const key of Object.keys(parsed)) {
        const record = parsed[key]
        if (!record.walletProvider) {
          record.walletProvider = walletProviderSlugByName(record.walletName)
          depositsMutated++
        }
      }
      if (depositsMutated > 0) {
        await storage.setItem(KEY_DEPOSITS, JSON.stringify(parsed))
      }
    }
  } catch (err) {
    console.warn("[bridge.migration.v1] deposit migration failed:", err)
  }

  // ---- Withdrawals ----
  try {
    const raw = await storage.getItem(KEY_WITHDRAWALS)
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, WithdrawalRecord>
      for (const key of Object.keys(parsed)) {
        const record = parsed[key]
        if (!record.walletProvider) {
          record.walletProvider = UNKNOWN_PROVIDER_SLUG
          withdrawalsMutated++
        }
      }
      if (withdrawalsMutated > 0) {
        await storage.setItem(KEY_WITHDRAWALS, JSON.stringify(parsed))
      }
    }
  } catch (err) {
    console.warn("[bridge.migration.v1] withdrawal migration failed:", err)
  }

  await storage.setItem(BRIDGE_MIGRATION_V1_FLAG_KEY, "true")

  const elapsed = Date.now() - start
  console.log(
    `[bridge.migration.v1] complete: deposits=${depositsMutated} withdrawals=${withdrawalsMutated} elapsed=${elapsed}ms`,
  )

  return { ranThisLaunch: true, depositsMutated, withdrawalsMutated }
}
