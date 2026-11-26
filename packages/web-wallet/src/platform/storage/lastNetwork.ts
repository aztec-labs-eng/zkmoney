import { bestEffort } from "@obsidion/core/errors"
import type { Database } from "@obsidion/front-core"
import { writeDeviceKeys } from "./deviceKeys"

/** The network this browser last picked in a flow, preselected next time. */
export function lastNetwork(saved: string | null): number | undefined {
  const id = Number(saved ?? undefined)
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}

/** A pick that cannot be saved is logged; the flow then opens on its default next time. */
export const rememberNetwork = (
  db: Database,
  key: "lastDepositNetwork" | "lastWithdrawNetwork",
  chainId: number,
) => void bestEffort("unknown", writeDeviceKeys(db, { [key]: String(chainId) }))
