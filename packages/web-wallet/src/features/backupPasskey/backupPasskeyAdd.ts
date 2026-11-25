import {
  fundingStarted,
  sealMasterKey,
  type BackupRotationRecord,
  type BackupRotations,
} from "@obsidion/front-core"
import {
  isPasskeyCancelled,
  type CeremonyObserver,
  type PasskeyCeremony,
} from "@obsidion/passkey-web"
import type { Address } from "viem"
import type { BackupAddTracker, BackupCreation } from "../../platform/auth/backupCreation"
import {
  BackupStepError,
  LeftoverPasskeyError,
} from "@obsidion/wallet-features/flows/backupPasskey/backupFailure"
import { sealBackup } from "../identity/backupPasskeyCreation"

/** What creating the backup passkey and saving the attempt needs. The rotation itself runs on the flow's deps. */
export interface BackupAddDeps {
  /** The L1 account the backup is installed on. */
  owner: Address
  /** A fresh copy of the master key, 32 bytes `Fr` big-endian; zeroed once sealed. */
  masterKey: () => Uint8Array
  create(
    ceremony: PasskeyCeremony,
    observe: CeremonyObserver,
    signal?: AbortSignal,
  ): Promise<BackupCreation>
  track: BackupAddTracker
  store: BackupRotations
  /** An upgrade run has yet to finish: the add would move the account out from under it. */
  upgradeUnfinished(): boolean
  seal?: typeof sealMasterKey
  now?: () => number
  attemptId?: () => string
}

/** Whether the user closed the passkey prompt or let it time out. */
export function passkeyDeclined(error: unknown): boolean {
  try {
    return isPasskeyCancelled(error)
  } catch {
    // An error whose fields throw when read is still a failure.
    return false
  }
}

/**
 * Create the backup passkey, seal the master key under its PRF and save the attempt. One attempt
 * per account: a record already saved refuses the new one, and so does an upgrade run that has yet
 * to finish, before any prompt. The tracker's row settles on the saved record: a refusal, a seal
 * error, an abort or a failed write ends the attempt with nothing kept.
 */
export function startBackupAdd(
  deps: BackupAddDeps,
  signal?: AbortSignal,
): Promise<BackupRotationRecord> {
  if (deps.upgradeUnfinished())
    return Promise.reject(new BackupStepError("upgrade", "an upgrade run has yet to finish"))
  return deps.track(async (ceremony, observe) => {
    const creation = await deps.create(ceremony, observe, signal)
    try {
      return await saveCreated(deps, creation, signal)
    } catch (err) {
      throw new LeftoverPasskeyError(err)
    }
  })
}

async function saveCreated(
  deps: BackupAddDeps,
  creation: BackupCreation,
  signal?: AbortSignal,
): Promise<BackupRotationRecord> {
  const backup = await sealBackup(creation, {
    owner: deps.owner,
    masterKey: deps.masterKey,
    ...(deps.seal && { seal: deps.seal }),
  })
  const at = deps.now?.() ?? Date.now()
  const record: BackupRotationRecord = {
    owner: deps.owner,
    attemptId: deps.attemptId?.() ?? crypto.randomUUID(),
    phase: "created",
    backup,
    fundings: [],
    createdAt: at,
    updatedAt: at,
  }
  // The abort is read in the same step as the insert, so an add ended while the store was being
  // read saves nothing.
  const stored = await deps.store.update(deps.owner, (current) => {
    signal?.throwIfAborted()
    return current ? null : record
  })
  if (stored !== record) throw new BackupStepError("pending", "an attempt is already pending")
  // An add ended while its record was being written drops that record, as long as it is still
  // this attempt and nothing was sent for it.
  if (signal?.aborted) {
    await deps.store.removeIf(
      deps.owner,
      (c) => c.attemptId === record.attemptId && c.phase === "created" && !fundingStarted(c),
    )
    signal.throwIfAborted()
  }
  return record
}
