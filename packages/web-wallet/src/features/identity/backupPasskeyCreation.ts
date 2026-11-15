import { sealMasterKey, type BackupRotationRecord } from "@obsidion/front-core"
import {
  bytesToBase64Url,
  runBackupPasskeyCreation,
  type BackupAddChoice,
  type CeremonyObserver,
  type PasskeyCeremony,
} from "@obsidion/passkey-web"
import type { Address } from "viem"
import { trackBackupPasskeyAdd } from "../../lib/backupPasskeyTelemetry"
import type { BackupAddTracker, BackupCreation } from "../../platform/auth/backupCreation"
import type { WebAlphaAuthService } from "../../platform/auth/WebAlphaAuthService"

/**
 * The name the backup passkey is created under: the account's tag, or a short form of the owner
 * for an identity without one. Either fits the user handle's name budget.
 */
export function backupUserName(handle: string | undefined, owner: Address): string {
  return handle || `${owner.slice(0, 6)}…${owner.slice(-4)}`
}

/**
 * Creates the account's backup passkey under its name, refused where the sign-up passkey's manager
 * would hold it too. Sign-up and a later add both create it here.
 */
export function backupCreator(
  auth: Pick<WebAlphaAuthService, "createBackupPasskey">,
  input: {
    handle: string | undefined
    owner: Address
    choice?: BackupAddChoice
    /** The sign-up passkey's id, where this browser recorded it. */
    signUpAaguid?: string
  },
): (
  ceremony: PasskeyCeremony,
  observe: CeremonyObserver,
  signal?: AbortSignal,
) => Promise<BackupCreation> {
  const userName = backupUserName(input.handle, input.owner)
  return (ceremony, observe, signal) =>
    auth.createBackupPasskey(runBackupPasskeyCreation, ceremony, {
      userName,
      observe,
      ...(input.choice && { choice: input.choice }),
      ...(input.signUpAaguid && { signUpAaguid: input.signUpAaguid }),
      ...(signal && { signal }),
    })
}

/** Reports one add attempt; `attempt` counts this sheet's tries from 1. */
export const backupAddTracker =
  (choice: BackupAddChoice | undefined, attempt: number): BackupAddTracker =>
  (run) =>
    trackBackupPasskeyAdd(run, { choice: choice ?? "none", attempt: attempt > 1 ? "2+" : "1" })

const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")

/**
 * The created backup as its record keeps it, with the master key sealed under its PRF for the L1
 * account `owner`. The PRF output and the master key copy are zeroed, sealed or not.
 */
export async function sealBackup(
  creation: BackupCreation,
  input: { owner: Address; masterKey: () => Uint8Array; seal?: typeof sealMasterKey },
): Promise<BackupRotationRecord["backup"] & { envelopeHex: string }> {
  const { created } = creation
  let masterKey: Uint8Array | undefined
  let envelope: Uint8Array
  try {
    masterKey = input.masterKey()
    envelope = await (input.seal ?? sealMasterKey)({
      masterKey,
      prfOutput: creation.prfOutput,
      slot: creation.slot,
      account: input.owner,
      credentialId: created.credentialId,
    })
  } finally {
    creation.prfOutput.fill(0)
    masterKey?.fill(0)
  }
  return {
    credentialId: created.credentialId,
    pubkeyHex: toHex(created.pubkey),
    envelopeHex: toHex(envelope),
    userHandle: bytesToBase64Url(created.userHandle),
    prfSlot: creation.slot,
    prfAaguid: created.aaguid,
    securityKey: creation.securityKey,
    transports: created.transports,
  }
}
