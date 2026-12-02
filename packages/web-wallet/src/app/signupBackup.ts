import { WalletError } from "@obsidion/core/errors"
import {
  BackupPasskeyRefusedError,
  ExistingBackupRefusedError,
  base64UrlToBytes,
  bytesToBase64Url,
  decodeUserHandle,
} from "@obsidion/passkey-web"
import { hexToBytes } from "viem"
import { recordProtection } from "@obsidion/wallet-features/backupPasskey/protection"
import {
  addSignupBackup,
  makeSignupBackup,
  saveSignupBackup,
} from "@obsidion/wallet-features/flows/backupPasskey/signupBackupAdd"
import type {
  MadeSignupBackup,
  SignupBackupFront,
} from "@obsidion/wallet-features/flows/onboarding/signupFlow"
import type { SignupPasskey } from "@obsidion/wallet-features/flows/onboarding/signupTransition"
import {
  accountBackupFor,
  accountRootFor,
  backupRecordFor,
  recordAddress,
  type BackupRecord,
} from "../platform/auth/WebPasskeyIdentityMap"
import type { DeviceState } from "../platform/storage/deviceKeys"
import { backupCreate, existingBackupPick } from "./backupPasskeyRuntime"

const passkeyOf = (record: BackupRecord | undefined): SignupPasskey => ({
  ...(record?.prfAaguid && { aaguid: record.prfAaguid }),
  securityKey: record?.securityKey === true,
  deviceBound: recordProtection(record ?? {}).deviceBound,
})

/**
 * The session account's passkeys as this browser recorded them: none before the first is made.
 * `staleFor` names the tag the backup's user handle carries when it is not `tag`: a new device
 * reads that name to find the wallet, so the backup must be made again under the claimed tag.
 */
export function selectAccountPasskeys(
  { credentialId, passkeyMap }: DeviceState,
  rpId: string,
  tag?: string,
): { root?: SignupPasskey; backup?: SignupPasskey; staleFor?: string } {
  const record = credentialId ? backupRecordFor(passkeyMap, credentialId) : undefined
  if (!credentialId || !record) return {}
  const address = recordAddress(passkeyMap, rpId, credentialId)
  const backup = address ? accountBackupFor(passkeyMap, rpId, address) : undefined
  const named = backup?.userHandle
    ? decodeUserHandle(base64UrlToBytes(backup.userHandle))
    : undefined
  // The sign-up passkey first, as the account record orders them, whichever of them signed in.
  const root = (record.backup && address && accountRootFor(passkeyMap, rpId, address)) || undefined
  return {
    root: passkeyOf(root ? backupRecordFor(passkeyMap, root) : record),
    ...(backup && {
      backup: passkeyOf(
        backupRecordFor(passkeyMap, bytesToBase64Url(hexToBytes(backup.credentialId))),
      ),
    }),
    ...(tag && named && named !== tag && { staleFor: named }),
  }
}

/** The facts the sign-up's cards show for a backup the browser just created. */
const createdPasskey = ({
  created,
  securityKey,
}: {
  created: { aaguid?: string; backupEligible?: boolean }
  securityKey: boolean
}): SignupPasskey => ({
  ...(created.aaguid && { aaguid: created.aaguid }),
  securityKey,
  deviceBound: recordProtection({ securityKey, backupEligible: created.backupEligible })
    .deviceBound,
})

/**
 * The sign-up's backup passkey on this page: the browser's passkey ceremony creates it, and the
 * shared add moves the one-key account to the two-key set before its claim.
 */
export const signupBackup: SignupBackupFront = {
  passkeyOf(session) {
    const { credentialId, passkeyMap } = session.device.get()
    return passkeyOf(credentialId ? backupRecordFor(passkeyMap, credentialId) : undefined)
  },

  madePasskeyOf(session, made) {
    const { securityKey, backupEligible } = session.auth.createdFacts(made.credentialId)
    return {
      ...(made.prfAaguid && { aaguid: made.prfAaguid }),
      securityKey,
      deviceBound: recordProtection({ securityKey, backupEligible }).deviceBound,
    }
  },

  async make({ session, made, tag, attempt, choice, signal }): Promise<MadeSignupBackup> {
    const sealed = await makeSignupBackup({
      session,
      secretKey: made.secretKey,
      signal,
      create: backupCreate(session, {
        userName: tag,
        attempt,
        ...(choice && { choice }),
        ...(made.prfAaguid && { signUpAaguid: made.prfAaguid }),
      }),
      credentialIdBytes: base64UrlToBytes,
    })
    return {
      credentialId: sealed.backup.credentialId,
      passkey: createdPasskey(sealed.creation),
      save: (input) => saveSignupBackup({ ...input, made: sealed }),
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
    return {
      account: added.account,
      session: added.session,
      passkey: createdPasskey(added.creation),
    }
  },

  async useExisting(input) {
    const { session } = input
    const signUpCredentialId = session.device.get().credentialId
    if (!signUpCredentialId)
      throw new WalletError("account.locked", "no session passkey to back up")
    const added = await addSignupBackup({
      session,
      keys: input.keys,
      tag: input.tag,
      signal: input.signal,
      create: existingBackupPick(session, {
        signUpCredentialId,
        tag: input.tag,
        attempt: input.attempt,
      }),
      credentialIdBytes: base64UrlToBytes,
    })
    return {
      account: added.account,
      session: added.session,
      passkey: createdPasskey({
        created: { backupEligible: added.creation.asserted.backupEligible },
        securityKey: false,
      }),
    }
  },

  sameManager: (error) =>
    error instanceof BackupPasskeyRefusedError && error.kind === "same-manager",

  refusal(error) {
    if (error instanceof ExistingBackupRefusedError)
      return { name: error.name, message: error.message }
    if (!(error instanceof BackupPasskeyRefusedError) || error.kind === "same-manager") return
    const provider = error.kind === "provider"
    return {
      name: provider ? "UnsupportedProviderError" : error.name,
      message: provider
        ? [error.copy.fix, error.copy.cleanup].filter(Boolean).join(" ")
        : error.message,
    }
  },
}
