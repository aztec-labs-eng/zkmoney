import { WalletError } from "@obsidion/core/errors"
import { base64UrlToBytes, bytesToBase64Url, decodeUserHandle } from "@obsidion/passkey-web"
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
      passkey: createdPasskey(added.creation),
    }
  },
}
