import {
  UNREAD,
  type BackupAddRelease,
  type BackupRotationRecord,
  type Session,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { BackupAddReleases } from "./backupAddTime"

export function useBackupAddRelease(
  session: { backupAddRelease: BackupAddReleases },
  shows: boolean,
  landedBlock: number | undefined,
): BackupAddRelease | "unreadable" | undefined {
  const state = useStore(shows ? session.backupAddRelease(landedBlock) : UNREAD)
  if (state.status === "failed") return "unreadable"
  if (state.status !== "ready") return undefined
  return landedBlock === undefined && state.error !== undefined ? "unreadable" : state.value
}

export function useFundingRow(
  session: Pick<Session, "withdrawals">,
  record: BackupRotationRecord | null,
): WithdrawalRecord | undefined {
  const { records } = useStore(session.withdrawals.list)
  const localId = record?.fundings.at(-1)?.localId
  return localId === undefined ? undefined : records.find((row) => row.localId === localId)
}
