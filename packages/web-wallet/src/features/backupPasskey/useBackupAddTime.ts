import {
  serviceStatus,
  UNREAD,
  type BackupAddRelease,
  type BackupRotationRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"

/**
 * The release for the funding that landed in `landedBlock`, or for one landing now, while a screen
 * `shows` the add's time and the wallet is up; undefined while it loads or where a read failed.
 */
export function useBackupAddRelease(
  shows: boolean,
  landedBlock: number | undefined,
): BackupAddRelease | undefined {
  const { backupAddRelease, wallet } = useSession()
  const up = useStore(wallet, serviceStatus) === "ready"
  const state = useStore(shows && up ? backupAddRelease(landedBlock) : UNREAD)
  if (state.status !== "ready") return undefined
  // A wait before landing counts from now, so one whose refresh failed has gone stale.
  return landedBlock === undefined && state.error !== undefined ? undefined : state.value
}

/** The attempt's funding as the withdrawal tracker has it; each send writes the same row. */
export function useFundingRow(record: BackupRotationRecord | null): WithdrawalRecord | undefined {
  const session = useSession()
  const { records } = useStore(session.withdrawals.list)
  const localId = record?.fundings.at(-1)?.localId
  return localId === undefined ? undefined : records.find((row) => row.localId === localId)
}
