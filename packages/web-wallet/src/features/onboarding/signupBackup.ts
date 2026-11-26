import {
  createOxideL1Reader,
  deriveBootstrapKey,
  registrationInstallsBackup,
  WalletError,
} from "@obsidion/front-core"
import { recordProtection, type BackupAddChoice } from "@obsidion/passkey-web"
import type { ObsidionWallet } from "@obsidion/sdk"
import { passkeySetRecords } from "../../platform/auth/passkeySetRecords"
import {
  accountBackupFor,
  backupRecordFor,
  recordAddress,
  type BackupRecord,
} from "../../platform/auth/WebPasskeyIdentityMap"
import type { DeviceState } from "../../platform/storage/deviceKeys"
import { backupAddTracker, backupCreator, sealBackup } from "../identity/backupPasskeyCreation"
import type { SignupPasskey } from "./OnboardingScreen/signupTransition"
import type { OnboardingKeys } from "../../session/account"
import {
  activeNamespace,
  handOffAccount,
  signedInAccount,
  type Session,
} from "../../session/session"
import { stageTicketSignupAccount } from "../paylink/ticketSignupAccount"

/** Whether the registration controller installs a backup passkey beside the sign-up one. */
export async function signupOffersBackup(session: Pick<Session, "page">): Promise<boolean> {
  const { env, publicClient } = await session.page.chain.oxideEnv.read()
  return registrationInstallsBackup(createOxideL1Reader(publicClient), env.registry)
}

const passkeyOf = (record: BackupRecord | undefined): SignupPasskey => ({
  ...(record?.prfAaguid && { aaguid: record.prfAaguid }),
  securityKey: record?.securityKey === true,
  deviceBound: recordProtection(record ?? {}).deviceBound,
})

/** What this browser recorded of the session's passkey when it was created. */
export function signupPasskeyOf(session: Pick<Session, "device">): SignupPasskey {
  const { credentialId, passkeyMap } = session.device.get()
  return passkeyOf(credentialId ? backupRecordFor(passkeyMap, credentialId) : undefined)
}

/** A passkey this page made that no account names yet. */
export function madePasskeyOf(
  auth: Pick<Session["auth"], "createdFacts">,
  made: { credentialId: string; prfAaguid?: string },
): SignupPasskey {
  const { securityKey, backupEligible } = auth.createdFacts(made.credentialId)
  return {
    ...(made.prfAaguid && { aaguid: made.prfAaguid }),
    securityKey,
    deviceBound: recordProtection({ securityKey, backupEligible }).deviceBound,
  }
}

/** The session account's passkeys as this browser recorded them: none before the first is made. */
export function selectAccountPasskeys(
  { credentialId, passkeyMap }: DeviceState,
  rpId: string,
): { root?: SignupPasskey; backup?: SignupPasskey } {
  const record = credentialId ? backupRecordFor(passkeyMap, credentialId) : undefined
  if (!credentialId || !record) return {}
  const address = recordAddress(passkeyMap, rpId, credentialId)
  const backup = address ? accountBackupFor(passkeyMap, rpId, address) : undefined
  return { root: passkeyOf(record), ...(backup && { backup: passkeyOf(backup) }) }
}

/** A backup passkey made and sealed for a signup's master key, which no record names yet. */
export type MadeBackup = Awaited<ReturnType<typeof makeSignupBackup>>

/** Creates a signup's backup passkey and seals the master key to it. Nothing is saved. */
export async function makeSignupBackup(input: {
  session: Pick<Session, "auth" | "page">
  secretKey: OnboardingKeys["secretKey"]
  /** The sign-up passkey's manager, which the backup may not share. */
  signUpAaguid?: string
  tag: string
  choice?: BackupAddChoice
  attempt: number
  signal?: AbortSignal
}) {
  const { session, secretKey, choice, signal } = input
  const { env, publicClient } = await session.page.chain.oxideEnv.read()
  const owner = await createOxideL1Reader(publicClient).predictAccountAddress(
    env.factory,
    deriveBootstrapKey(secretKey).address,
  )
  const create = backupCreator(session.auth, {
    handle: input.tag,
    owner,
    ...(choice && { choice }),
    ...(input.signUpAaguid && { signUpAaguid: input.signUpAaguid }),
  })
  const creation = await backupAddTracker(choice, input.attempt)((c, o) => create(c, o, signal))
  const { created } = creation
  const backup = await sealBackup(creation, {
    owner,
    masterKey: () => new Uint8Array(secretKey.toBuffer()),
  })
  const passkey: SignupPasskey = {
    aaguid: created.aaguid,
    securityKey: creation.securityKey,
    deviceBound: !created.backupEligible,
  }
  return { owner, backup, passkey }
}

/** Moves a signup's saved one-key account to the two-key address its made backup completes. */
export async function saveSignupBackup(input: {
  session: Session
  wallet: ObsidionWallet
  keys: OnboardingKeys
  tag: string
  made: MadeBackup
  /** The payment link a ticket signup is bound to. */
  ticketId?: string
}) {
  const { session, wallet, keys } = input
  const { owner, backup } = input.made
  const { auth, device } = session
  const credentialId = device.get().credentialId
  if (!credentialId) throw new WalletError("account.locked", "no session passkey to back up")
  const rootRecord = await auth.accountRecord(keys.account.getAddress().toString())
  const root = { credentialId, pubkeyHex: rootRecord?.pubkey ?? keys.pubkeyHex.replace(/^0x/, "") }
  const set = [root.pubkeyHex, backup.pubkeyHex]
  const address = (await wallet.deriveAccountAddress(keys.secretKey, set)).toString()
  const authProvider = auth.providerFor({ ...root, passkeys: set })
  const account = await wallet.createObsidionAccount(keys.secretKey, authProvider)
  if (account.getAddress().toString() !== address)
    throw new WalletError("invariant", "the two-key account is not at the set's address")
  const records = passkeySetRecords({ root, rootRecord, backup, owner, address, set })
  const accounts = signedInAccount(session)
  await accounts.ready
  const { prefix } = activeNamespace(device)
  const held = auth.holdsSession(credentialId)
  await session.database.write(async (w) => {
    await auth.stageRecoveryMetadata(w, records)
    await accounts.apply(
      {
        type: "moved",
        completeAddress: account.getCompleteAddress().toString(),
        signer: { credentialId, pubkey: root.pubkeyHex },
      },
      w.scoped(prefix),
    )
    if (input.ticketId)
      stageTicketSignupAccount(w, session.page.config.rpId, input.ticketId, {
        credentialId,
        l2Address: address,
        tag: input.tag,
      })
    if (!held()) throw new WalletError("aborted", "the session changed")
  })
  for (const record of records) await auth.recordLearned(record.credentialId)
  const generation = await auth.commitSecret(
    { secretKey: keys.secretKey, authProvider },
    () => device.get().credentialId === credentialId,
  )
  if (generation === false || !auth.sessionHeld(generation))
    throw new WalletError("aborted", "the session changed")
  return {
    account,
    session: handOffAccount(session, account),
    passkey: input.made.passkey,
  }
}

/** Backs up a signup's saved one-key account before its claim. */
export async function addSignupBackup(input: {
  session: Session
  wallet: ObsidionWallet
  keys: OnboardingKeys
  tag: string
  choice?: BackupAddChoice
  attempt: number
  ticketId?: string
  signal?: AbortSignal
}) {
  const { session, keys } = input
  const rootRecord = await session.auth.accountRecord(keys.account.getAddress().toString())
  const made = await makeSignupBackup({
    ...input,
    secretKey: keys.secretKey,
    ...(rootRecord?.prfAaguid && { signUpAaguid: rootRecord.prfAaguid }),
  })
  return saveSignupBackup({ ...input, made })
}
