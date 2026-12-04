import {
  serviceStatus,
  UNREAD,
  type BackupAddRelease,
  type BackupRotationRecord,
  type Session,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { BackupAddReleases } from "./backupAddTime"

/**
 * The release for the funding that landed in `landedBlock`, or for one landing now, while a screen
 * `shows` the add's time and the wallet is up; undefined while it loads, `unreadable` where its
 * read failed.
 */
export function useBackupAddRelease(
  session: Pick<Session, "wallet"> & { backupAddRelease: BackupAddReleases },
  shows: boolean,
  landedBlock: number | undefined,
): BackupAddRelease | "unreadable" | undefined {
  const { backupAddRelease, wallet } = session
  const up = useStore(wallet, serviceStatus) === "ready"
  const state = useStore(shows && up ? backupAddRelease(landedBlock) : UNREAD)
  if (state.status === "failed") return "unreadable"
  if (state.status !== "ready") return undefined
  // A wait before landing counts from now, so one whose refresh failed has gone stale.
  return landedBlock === undefined && state.error !== undefined ? "unreadable" : state.value
}

/** The attempt's funding as the withdrawal tracker has it; each send writes the same row. */
export function useFundingRow(
  session: Pick<Session, "withdrawals">,
  record: BackupRotationRecord | null,
): WithdrawalRecord | undefined {
  const { records } = useStore(session.withdrawals.list)
  const localId = record?.fundings.at(-1)?.localId
  return localId === undefined ? undefined : records.find((row) => row.localId === localId)
}
