import type { BackupKeyCreation } from "@obsidion/core/types"
import {
  pubkeyToR1KeyArg,
  recoverySecret,
  sealMasterKey,
  type BackupRotationRecord,
  type BackupRotations,
  type PasskeyPolicy,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { WalletError } from "@obsidion/core/errors"
import type { UpgradeStatus } from "../../migration/upgradeState"
import {
  deriveMskFromPrfOutput,
  recoveryEntryToHex,
  type backupPointerEntry,
  type RecoveryEntry,
} from "@obsidion/sdk"
import { bytesToHex, type Address } from "viem"
import { BackupStepError, LeftoverPasskeyError } from "./backupFailure"
import type { BackupFlowDeps } from "./backupFlowDeps"
import type { BackupAddChoice } from "../identity/backupPasskeyTerms"

/** What creating the backup passkey and saving the attempt needs. The rotation itself runs on the flow's deps. */
export interface BackupAddDeps {
  /** The L1 account the backup is installed on. */
  owner: Address
  /** A fresh copy of the master key, 32 bytes `Fr` big-endian; zeroed once sealed. */
  masterKey: () => Uint8Array
  /**
   * Creates the backup passkey, hands it to `save` and reports the attempt once `save` settles, so
   * a refusal, a passkey whose response failed to decode and a failed save are all described.
   */
  create<T>(save: (creation: BackupKeyCreation) => Promise<T>, signal?: AbortSignal): Promise<T>
  /** Writes the passkey's handle as its record keeps it. */
  passkey: Pick<PasskeyPolicy, "base64Url">
  store: BackupRotations
  /** An upgrade run has yet to finish: the add would move the account out from under it. */
  upgradeUnfinished(): boolean
  /** Seals the master key to the backup's PRF output: its envelope. */
  seal: typeof sealMasterKey
  /** Seals the backup's recovery pointer to its envelope. */
  sealPointer: typeof backupPointerEntry
  /** Wall time, ms epoch. */
  now: () => number
  attemptId?: () => string
}

/** The backup passkey's add and rotation deps, which the front builds over its passkey and its links. */
export interface BackupPasskeyDeps {
  /** The add's deps for the session and `owner`; `attempt` is the add's try in this sheet, from 1. */
  add(input: {
    session: Session
    owner: Address
    choice?: BackupAddChoice
    attempt?: number
    /** Where the account's upgrade stands, read when the add starts. */
    upgrade: Pick<ReadonlyStore<UpgradeStatus>, "get">
  }): Promise<BackupAddDeps>
  /**
   * The rotation flow's deps for the session and `owner`; the front's own re-root hands the page
   * the two-key account.
   */
  flow(input: { session: Session; owner: Address }): Promise<BackupFlowDeps>
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    backupPasskeyDeps: BackupPasskeyDeps
  }
}

const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")

/**
 * Create the backup passkey, seal the master key under its PRF and save the attempt. One attempt
 * per account: a record already saved refuses the new one, and so does an upgrade run that has yet
 * to finish, before any prompt. The attempt's report settles on the saved record: a refusal, a seal
 * error, an abort or a failed write ends the attempt with nothing kept.
 */
export function startBackupAdd(
  deps: BackupAddDeps,
  signal?: AbortSignal,
): Promise<BackupRotationRecord> {
  if (deps.upgradeUnfinished())
    return Promise.reject(new WalletError("backupPasskey.upgradeUnfinished"))
  return deps.create(async (creation) => {
    try {
      return await saveCreated(deps, creation, signal)
    } catch (err) {
      throw new LeftoverPasskeyError(err)
    }
  }, signal)
}

/**
 * Seals the master key under the new backup passkey's PRF output for `owner`, and the recovery
 * pointer to that envelope, and returns the backup's record fields. The PRF output and the master
 * key copy are zeroed either way.
 */
export async function sealBackup(
  creation: BackupKeyCreation,
  deps: Pick<BackupAddDeps, "owner" | "masterKey" | "passkey" | "seal" | "sealPointer">,
): Promise<BackupRotationRecord["backup"] & { envelopeHex: string }> {
  const { created } = creation
  let masterKey: Uint8Array | undefined
  let envelope: Uint8Array
  let pointer: RecoveryEntry
  try {
    masterKey = deps.masterKey()
    envelope = await deps.seal({
      masterKey,
      prfOutput: creation.prfOutput,
      slot: creation.slot,
      account: deps.owner,
      credentialId: created.credentialId,
    })
    // Sealed under the candidate a sign-in with this passkey derives from the same PRF output.
    const candidate = recoverySecret(deriveMskFromPrfOutput(creation.prfOutput))
    pointer = await deps.sealPointer(candidate, {
      key: pubkeyToR1KeyArg(toHex(created.pubkey)),
      account: deps.owner,
      envelope: bytesToHex(envelope),
    })
  } finally {
    creation.prfOutput.fill(0)
    masterKey?.fill(0)
  }
  return {
    credentialId: created.credentialId,
    pubkeyHex: toHex(created.pubkey),
    envelopeHex: toHex(envelope),
    pointer: recoveryEntryToHex(pointer),
    userHandle: deps.passkey.base64Url(created.userHandle),
    prfSlot: creation.slot,
    prfAaguid: created.aaguid,
    securityKey: creation.securityKey,
    ...(created.backupEligible !== undefined && { backupEligible: created.backupEligible }),
    transports: created.transports,
    ...(creation.nonDiscoverable && { nonDiscoverable: true }),
  }
}

async function saveCreated(
  deps: BackupAddDeps,
  creation: BackupKeyCreation,
  signal?: AbortSignal,
): Promise<BackupRotationRecord> {
  const backup = await sealBackup(creation, deps)
  const at = deps.now()
  const record: BackupRotationRecord = {
    owner: deps.owner,
    attemptId: deps.attemptId?.() ?? crypto.randomUUID(),
    phase: "created",
    backup,
    fundings: [],
    createdAt: at,
    updatedAt: at,
  }
  // An add ended before its insert saves nothing.
  signal?.throwIfAborted()
  const { applied } = await deps.store.apply(deps.owner, { type: "created", record })
  if (!applied) throw new BackupStepError("pending", "an attempt is already pending")
  // An add ended while its record was being written drops that record, as long as it is still
  // this attempt and nothing was sent for it.
  if (signal?.aborted) {
    const abandoned = { type: "abandoned", attemptId: record.attemptId, at: deps.now() } as const
    await deps.store.apply(deps.owner, abandoned)
    signal.throwIfAborted()
  }
  return record
}
