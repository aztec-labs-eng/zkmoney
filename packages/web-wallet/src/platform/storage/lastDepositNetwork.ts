import { bestEffort } from "@obsidion/core/errors"
import type { Database } from "@obsidion/front-core"
import { writeDeviceKeys } from "./deviceKeys"

export function lastDepositNetwork(saved: string | null): number | undefined {
  const id = Number(saved ?? undefined)
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}

export const rememberDepositNetwork = (db: Database, chainId: number) =>
  void bestEffort("unknown", writeDeviceKeys(db, { lastDepositNetwork: String(chainId) }))

export const lastWithdrawNetwork = lastDepositNetwork

export const rememberWithdrawNetwork = (db: Database, chainId: number) =>
  void bestEffort("unknown", writeDeviceKeys(db, { lastWithdrawNetwork: String(chainId) }))
