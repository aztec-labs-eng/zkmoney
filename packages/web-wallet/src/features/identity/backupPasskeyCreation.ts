import { sealMasterKey } from "@obsidion/front-core"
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

/** The tag, else a short owner: either fits the user handle's name budget. */
export const backupUserName = (handle: string | undefined, owner: Address) =>
  handle || `${owner.slice(0, 6)}…${owner.slice(-4)}`

export function backupCreator(
  auth: Pick<WebAlphaAuthService, "createBackupPasskey">,
  input: {
    handle: string | undefined
    owner: Address
    choice?: BackupAddChoice
    signUpAaguid?: string
  },
) {
  const { handle, owner, ...hints } = input
  const userName = backupUserName(handle, owner)
  return (ceremony: PasskeyCeremony, observe: CeremonyObserver, signal?: AbortSignal) =>
    auth.createBackupPasskey(runBackupPasskeyCreation, ceremony, {
      userName,
      observe,
      ...hints,
      ...(signal && { signal }),
    })
}

export const backupAddTracker =
  (choice: BackupAddChoice | undefined, attempt: number): BackupAddTracker =>
  (run) =>
    trackBackupPasskeyAdd(run, { choice: choice ?? "none", attempt: attempt > 1 ? "2+" : "1" })

const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")

/** The backup's record fields; the PRF output and the master key copy are zeroed either way. */
export async function sealBackup(
  creation: BackupCreation,
  input: { owner: Address; masterKey: () => Uint8Array; seal?: typeof sealMasterKey },
) {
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
