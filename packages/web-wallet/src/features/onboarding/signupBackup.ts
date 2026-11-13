import {
  createOxideL1Reader,
  deriveBootstrapKey,
  registrationInstallsBackup,
  sealMasterKey,
  WalletError,
} from "@obsidion/front-core"
import {
  runBackupPasskeyCreation,
  sameBackupManager,
  bytesToBase64Url,
  type BackupAddChoice,
} from "@obsidion/passkey-web"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import { trackBackupPasskeyAdd } from "../../lib/backupPasskeyTelemetry"
import { passkeySetRecords } from "../../platform/auth/passkeySetRecords"
import { backupRecordFor } from "../../platform/auth/WebPasskeyIdentityMap"
import { backupUserName } from "../backupPasskey/backupPasskeyRuntime"
import { recordProtection } from "../backupPasskey/protection"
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

/** What this browser recorded of the session's passkey when it was created. */
export function signupPasskeyOf(session: Pick<Session, "device">): SignupPasskey {
  const { credentialId, passkeyMap } = session.device.get()
  const record = credentialId ? backupRecordFor(passkeyMap, credentialId) : undefined
  return {
    ...(record?.prfAaguid && { aaguid: record.prfAaguid }),
    securityKey: record?.securityKey === true,
    deviceBound: recordProtection(record ?? {}).deviceBound,
  }
}

export type SignupBackup =
  | { kind: "added"; account: ObsidionAccount; session: Session; passkey: SignupPasskey }
  /** The backup landed in the sign-up passkey's own manager, so it adds no protection. */
  | { kind: "sameManager" }

const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")

/**
 * Creates a backup passkey for a signup's one-key account, before its claim, and makes the account
 * the two-key one: the master key is sealed under the backup for the L1 account the registration
 * deploys, then the identity records, the saved account and a ticket signup's binding move to the
 * set's address in one write, and the session signs over the set.
 */
export async function addSignupBackup(input: {
  session: Session
  wallet: ObsidionWallet
  keys: OnboardingKeys
  tag: string
  choice?: BackupAddChoice
  attempt: number
  /** The payment link a ticket signup is bound to. */
  ticketId?: string
  signal?: AbortSignal
}): Promise<SignupBackup> {
  const { session, wallet, keys, choice, signal } = input
  const { auth, device } = session
  const credentialId = device.get().credentialId
  if (!credentialId) throw new WalletError("account.locked", "no session passkey to back up")
  const rootRecord = await auth.accountRecord(keys.account.getAddress().toString())
  const { env, publicClient } = await session.page.chain.oxideEnv.read()
  const owner = await createOxideL1Reader(publicClient).predictAccountAddress(
    env.factory,
    deriveBootstrapKey(keys.secretKey).address,
  )
  const creation = await trackBackupPasskeyAdd(
    (ceremony, observe) =>
      auth.createBackupPasskey(runBackupPasskeyCreation, ceremony, {
        userName: backupUserName(input.tag, owner),
        observe,
        ...(choice && { choice }),
        ...(signal && { signal }),
      }),
    { choice: choice ?? "none", attempt: input.attempt > 1 ? "2+" : "1" },
  )
  const { created } = creation
  const masterKey = new Uint8Array(keys.secretKey.toBuffer())
  let envelope: Uint8Array
  try {
    const same = sameBackupManager(rootRecord?.prfAaguid, {
      aaguid: created.aaguid,
      securityKey: creation.securityKey,
    })
    if (same) return { kind: "sameManager" }
    envelope = await sealMasterKey({
      masterKey,
      prfOutput: creation.prfOutput,
      slot: creation.slot,
      account: owner,
      credentialId: created.credentialId,
    })
  } finally {
    creation.prfOutput.fill(0)
    masterKey.fill(0)
  }

  const root = { credentialId, pubkeyHex: rootRecord?.pubkey ?? keys.pubkeyHex.replace(/^0x/, "") }
  const set = [root.pubkeyHex, toHex(created.pubkey)]
  const address = (await wallet.deriveAccountAddress(keys.secretKey, set)).toString()
  const authProvider = auth.providerFor({ ...root, passkeys: set })
  const account = await wallet.createObsidionAccount(keys.secretKey, authProvider)
  if (account.getAddress().toString() !== address)
    throw new WalletError("invariant", "the two-key account is not at the set's address")
  const records = passkeySetRecords({
    root,
    rootRecord,
    backup: {
      credentialId: created.credentialId,
      pubkeyHex: set[1]!,
      envelopeHex: toHex(envelope),
      userHandle: bytesToBase64Url(created.userHandle),
      prfSlot: creation.slot,
      prfAaguid: created.aaguid,
      securityKey: creation.securityKey,
      transports: created.transports,
    },
    owner,
    address,
    set,
  })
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
    kind: "added",
    account,
    session: handOffAccount(session, account),
    passkey: {
      aaguid: created.aaguid,
      securityKey: creation.securityKey,
      deviceBound: !created.backupEligible,
    },
  }
}
