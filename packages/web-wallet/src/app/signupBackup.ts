import { base64UrlToBytes, BackupPasskeyRefusedError } from "@obsidion/passkey-web"
import { recordProtection } from "@obsidion/wallet-features/backupPasskey/protection"
import { addSignupBackup } from "@obsidion/wallet-features/flows/backupPasskey/signupBackupAdd"
import type { SignupBackupFront } from "@obsidion/wallet-features/flows/onboarding/signupFlow"
import { backupRecordFor } from "../platform/auth/WebPasskeyIdentityMap"
import { backupCreate } from "./backupPasskeyRuntime"

/**
 * The sign-up's backup passkey on this page: the browser's passkey ceremony creates it, and the
 * shared add moves the one-key account to the two-key set before its claim.
 */
export const signupBackup: SignupBackupFront = {
  passkeyOf(session) {
    const { credentialId, passkeyMap } = session.device.get()
    const record = credentialId ? backupRecordFor(passkeyMap, credentialId) : undefined
    return {
      ...(record?.prfAaguid && { aaguid: record.prfAaguid }),
      securityKey: record?.securityKey === true,
      deviceBound: recordProtection(record ?? {}).deviceBound,
    }
  },

  async add(input) {
    const { session } = input
    const { credentialId, passkeyMap } = session.device.get()
    const signUpAaguid = credentialId && backupRecordFor(passkeyMap, credentialId)?.prfAaguid
    const added = await addSignupBackup({
      session,
      keys: input.keys,
      tag: input.tag,
      ...(input.ticketId && { ticketId: input.ticketId }),
      signal: input.signal,
      create: backupCreate(session, {
        userName: input.tag,
        attempt: input.attempt,
        ...(input.choice && { choice: input.choice }),
        ...(signUpAaguid && { signUpAaguid }),
      }),
      credentialIdBytes: base64UrlToBytes,
    })
    const { created, securityKey } = added.creation
    return {
      account: added.account,
      session: added.session,
      passkey: {
        ...(created.aaguid && { aaguid: created.aaguid }),
        securityKey,
        deviceBound: !created.backupEligible,
      },
    }
  },

  sameManager: (error) =>
    error instanceof BackupPasskeyRefusedError && error.kind === "same-manager",
}
