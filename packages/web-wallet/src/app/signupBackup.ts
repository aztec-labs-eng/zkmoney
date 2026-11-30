import { deriveBootstrapKey, stageTicketSignupAccount, WalletError } from "@obsidion/front-core"
import {
  BackupPasskeyRefusedError,
  base64UrlToBytes,
  decodeUserHandle,
} from "@obsidion/passkey-web"
import { recordProtection } from "@obsidion/wallet-features/backupPasskey/protection"
import { predictAccountAddressLocally } from "@obsidion/sdk"
import { sealBackup } from "@obsidion/wallet-features/flows/backupPasskey/backupPasskeyAdd"
import { passkeySetRecords } from "@obsidion/wallet-features/flows/backupPasskey/rerootToPasskeySet"
import type {
  MadeSignupBackup,
  SignupBackupFront,
  SignupSession,
} from "@obsidion/wallet-features/flows/onboarding/signupFlow"
import type { SignupPasskey } from "@obsidion/wallet-features/flows/onboarding/signupTransition"
import type { OnboardingKeys } from "@obsidion/front-core"
import type { Address } from "viem"
import {
  accountBackupFor,
  backupRecordFor,
  recordAddress,
  type BackupRecord,
} from "../platform/auth/WebPasskeyIdentityMap"
import type { DeviceState } from "../platform/storage/deviceKeys"
import { backupCreate } from "./backupPasskeyRuntime"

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
  return {
    root: passkeyOf(record),
    ...(backup && { backup: passkeyOf(backupRecordFor(passkeyMap, backup.credentialId)) }),
    ...(tag && named && named !== tag && { staleFor: named }),
  }
}

/** Creates a backup passkey and seals `secretKey` to it, before any record names it. */
async function makeBackup(input: {
  session: SignupSession
  secretKey: OnboardingKeys["secretKey"]
  /** The sign-up passkey's manager, which the backup may not share. */
  signUpAaguid?: string
  tag: string
  choice?: Parameters<SignupBackupFront["add"]>[0]["choice"]
  attempt: number
  signal: AbortSignal
}): Promise<MadeSignupBackup> {
  const { session, secretKey, signal } = input
  const { page } = session
  const { env } = await page.chain.oxideEnv.read()
  const owner = predictAccountAddressLocally(
    env.factory as Address,
    deriveBootstrapKey(secretKey).address,
  )
  const create = backupCreate(session, {
    userName: input.tag,
    attempt: input.attempt,
    ...(input.choice && { choice: input.choice }),
    ...(input.signUpAaguid && { signUpAaguid: input.signUpAaguid }),
  })
  const { creation, backup } = await create(
    async (creation) => ({
      creation,
      backup: await sealBackup(creation, {
        owner,
        masterKey: () => new Uint8Array(secretKey.toBuffer()),
        passkey: page.platform.passkey,
      }),
    }),
    signal,
  )
  return {
    credentialId: backup.credentialId,
    passkey: {
      ...(creation.created.aaguid && { aaguid: creation.created.aaguid }),
      securityKey: creation.securityKey,
      deviceBound: !creation.created.backupEligible,
    },
    /** Moves the one-key account to the two-key set in one write before its claim. */
    async save({ session, keys, tag, ticketId }) {
      const { auth, device } = session
      const credentialId = device.get().credentialId
      if (!credentialId) throw new WalletError("account.locked", "no session passkey to back up")
      const wallet = await session.wallet.ready()
      const rootRecord = await auth.accountRecord(keys.account.getAddress().toString())
      const root = {
        credentialId,
        pubkeyHex: rootRecord?.pubkey ?? keys.pubkeyHex.replace(/^0x/, ""),
      }
      const set = [root.pubkeyHex, backup.pubkeyHex]
      const address = (await wallet.deriveAccountAddress(keys.secretKey, set)).toString()
      const authProvider = auth.providerFor({ ...root, passkeys: set })
      const account = await wallet.createObsidionAccount(keys.secretKey, authProvider)
      if (account.getAddress().toString() !== address)
        throw new WalletError("invariant", "the two-key account is not at the set's address")
      const records = passkeySetRecords({ root, rootRecord, backup, owner, address, set })
      const accounts = page.platform.session.signedInAccount(session)
      await accounts.ready
      const { prefix } = page.platform.session.activeNamespace(device)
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
        if (ticketId)
          stageTicketSignupAccount(w, page.config.rpId, ticketId, {
            credentialId,
            l2Address: address,
            tag,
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
      return { account, session: page.platform.session.handOff(session, account) }
    },
  }
}

/**
 * The sign-up's backup passkey on this page: the passkey is created and sealed as a Settings add
 * creates it, and the one-key account moves to the two-key set in one write before its claim.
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

  make: ({ made, ...input }) =>
    makeBackup({
      ...input,
      secretKey: made.secretKey,
      ...(made.prfAaguid && { signUpAaguid: made.prfAaguid }),
    }),

  async add(input) {
    const { session, keys } = input
    const rootRecord = await session.auth.accountRecord(keys.account.getAddress().toString())
    const made = await makeBackup({
      ...input,
      secretKey: keys.secretKey,
      ...(rootRecord?.prfAaguid && { signUpAaguid: rootRecord.prfAaguid }),
    })
    const saved = await made.save(input)
    return { ...saved, passkey: made.passkey }
  },

  sameManager: (error) =>
    error instanceof BackupPasskeyRefusedError && error.kind === "same-manager",

  refusal(error) {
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
