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

export interface SealedSignupBackup<C extends BackupKeyCreation> {
  creation: C
  backup: Awaited<ReturnType<typeof sealBackup>>
  owner: Address
}

export async function makeSignupBackup<C extends BackupKeyCreation>(input: {
  session: Pick<RerootSession, "page">
  secretKey: OnboardingKeys["secretKey"]
  signal: AbortSignal
  create<T>(seal: (creation: C) => Promise<T>, signal?: AbortSignal): Promise<T>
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
    backupKeyPayload({
      pubkey: pubkeyToR1KeyArg(backup.pubkeyHex),
      credentialId: bytesToHex(input.credentialIdBytes(backup.credentialId)),
      envelope: `0x${backup.envelopeHex}`,
    })
    return { creation, backup }
  }, signal)
  return { creation, backup, owner }
}

export async function saveSignupBackup(input: {
  session: RerootSession
  keys: OnboardingKeys
  tag: string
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
