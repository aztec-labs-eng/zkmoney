import { WalletError } from "@obsidion/core/errors"
import type { BackupKeyCreation } from "@obsidion/core/types"
import {
  deriveBootstrapKey,
  pubkeyToR1KeyArg,
  sealMasterKey,
  stageTicketSignupAccount,
  type OnboardingKeys,
  type Session,
} from "@obsidion/front-core/headless"
import {
  backupKeyPayload,
  backupPointerEntry,
  predictAccountAddressLocally,
  type ObsidionAccount,
} from "@obsidion/sdk"
import { bytesToHex, type Address } from "viem"
import { rerootDeps, type RerootSession } from "./backupFlowDeps"
import { sealBackup } from "./backupPasskeyAdd"
import { moveToPasskeySet } from "./rerootToPasskeySet"

/** A backup passkey created and sealed for a master key, which no record names yet. */
export interface SealedSignupBackup<C extends BackupKeyCreation> {
  creation: C
  backup: Awaited<ReturnType<typeof sealBackup>>
  /** The L1 account the envelope is sealed for. */
  owner: Address
}

/**
 * Creates a sign-up's backup passkey and seals `secretKey` to it, as a Settings add does. A passkey
 * whose credential id no backup key can carry ends here, before anything is written: the
 * registration's install would refuse it on every try, with the account already on the set.
 */
export async function makeSignupBackup<C extends BackupKeyCreation>(input: {
  session: Pick<RerootSession, "page">
  secretKey: OnboardingKeys["secretKey"]
  signal: AbortSignal
  /** Creates the backup passkey, hands it to `seal` and reports the attempt once `seal` settles. */
  create<T>(seal: (creation: C) => Promise<T>, signal?: AbortSignal): Promise<T>
  /** The bytes of a backup passkey's base64url credential id. */
  credentialIdBytes(credentialId: string): Uint8Array
}): Promise<SealedSignupBackup<C>> {
  const { session, secretKey, signal } = input
  const { page } = session
  const { env } = await page.chain.oxideEnv.read(signal)
  const owner = predictAccountAddressLocally(
    env.factory as Address,
    deriveBootstrapKey(secretKey).address,
  )
  const { creation, backup } = await input.create(async (creation) => {
    const backup = await sealBackup(creation, {
      owner,
      masterKey: () => new Uint8Array(secretKey.toBuffer()),
      passkey: page.platform.passkey,
      seal: sealMasterKey,
      sealPointer: backupPointerEntry,
    })
    // The key the registration installs for the backup: an id it can't carry refuses here.
    backupKeyPayload({
      pubkey: pubkeyToR1KeyArg(backup.pubkeyHex),
      credentialId: bytesToHex(input.credentialIdBytes(backup.credentialId)),
      envelope: `0x${backup.envelopeHex}`,
    })
    return { creation, backup }
  }, signal)
  return { creation, backup, owner }
}

/**
 * Moves the saved one-key account to the two-key set a made backup completes, before its claim,
 * so the registration installs both passkeys.
 */
export async function saveSignupBackup(input: {
  session: RerootSession
  keys: OnboardingKeys
  tag: string
  /** The payment link a ticket signup is bound to; the two-key account's binding commits with it. */
  ticketId?: string
  signal?: AbortSignal
  made: Pick<SealedSignupBackup<BackupKeyCreation>, "backup" | "owner">
}): Promise<{ account: ObsidionAccount; session: Session }> {
  const { session, keys, tag, ticketId, made } = input
  const { auth, device, page } = session
  const credentialId = device.get().credentialId
  if (!credentialId) throw new WalletError("account.locked", "no session passkey to back up")
  const wallet = await session.wallet.ready(input.signal)
  const oneKeyAddress = keys.account.getAddress().toString()
  const rootRecord = await auth.accountRecord(oneKeyAddress)
  const deps = rerootDeps({
    session,
    wallet,
    secretKey: keys.secretKey,
    oneKeyAddress,
    root: { credentialId, pubkeyHex: rootRecord?.pubkey ?? keys.pubkeyHex.replace(/^0x/, "") },
    switchAccount: () => {},
    ...(ticketId && {
      stage: (w, account) =>
        stageTicketSignupAccount(w, page.config.rpId, ticketId, {
          credentialId,
          l2Address: account.getAddress().toString(),
          tag,
        }),
    }),
  })
  const account = await moveToPasskeySet(deps, made)
  return { account, session: page.platform.session.handOff(session, account) }
}

/** A sign-up's backup passkey for a saved account: made, then the account moves to the set. */
export async function addSignupBackup<C extends BackupKeyCreation>(input: {
  session: RerootSession
  keys: OnboardingKeys
  tag: string
  ticketId?: string
  signal: AbortSignal
  create<T>(seal: (creation: C) => Promise<T>, signal?: AbortSignal): Promise<T>
  credentialIdBytes(credentialId: string): Uint8Array
}): Promise<{ account: ObsidionAccount; session: Session; creation: C }> {
  const made = await makeSignupBackup<C>({ ...input, secretKey: input.keys.secretKey })
  const saved = await saveSignupBackup({ ...input, made })
  return { ...saved, creation: made.creation }
}
