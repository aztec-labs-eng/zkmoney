import { WalletError } from "../errors"
import type { Session } from "../session/session"
import type { RecordSet } from "../store/persistentStore"
import { memoryStore } from "../store/store"
import type { BackupRotationRecord, BackupRotations } from "./backupRotations"

/** The saved records; `loading` until the first read lands, `unreadable` once a read failed. */
export type SavedRotations = readonly BackupRotationRecord[] | "loading" | "unreadable"

/** A record, none, or why none can be told yet. */
export type BackupRotationState = BackupRotationRecord | null | "loading" | "unreadable"

const NO_ROTATIONS = memoryStore<RecordSet<BackupRotationRecord>>({
  records: [],
  loaded: true,
  failed: false,
}).readonly

/** The account's rotations; a visitor has none. */
export const rotationView = (open: Pick<Session, "backupRotations">) =>
  open.backupRotations?.view ?? NO_ROTATIONS

export const savedRotations = ({
  records,
  loaded,
  failed,
}: RecordSet<BackupRotationRecord>): SavedRotations =>
  failed ? "unreadable" : loaded ? records : "loading"

/** The account's rotations, for flows only an account reaches. */
export function accountRotations(open: Pick<Session, "backupRotations">): BackupRotations {
  if (!open.backupRotations) throw new WalletError("wallet.notReady", "no account session")
  return open.backupRotations
}
