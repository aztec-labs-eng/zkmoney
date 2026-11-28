import { deriveBootstrapKey, stageTicketSignupAccount, WalletError } from "@obsidion/front-core"
import { BackupPasskeyRefusedError } from "@obsidion/passkey-web"
import { recordProtection } from "@obsidion/wallet-features/backupPasskey/protection"
import { predictAccountAddressLocally } from "@obsidion/sdk"
import { sealBackup } from "@obsidion/wallet-features/flows/backupPasskey/backupPasskeyAdd"
import { passkeySetRecords } from "@obsidion/wallet-features/flows/backupPasskey/rerootToPasskeySet"
import type { SignupBackupFront } from "@obsidion/wallet-features/flows/onboarding/signupFlow"
import type { Address } from "viem"
import { backupRecordFor } from "../platform/auth/WebPasskeyIdentityMap"
import { backupCreate } from "./backupPasskeyRuntime"

/**
 * The sign-up's backup passkey on this page: the passkey is created and sealed as a Settings add
 * creates it, and the one-key account moves to the two-key set in one write before its claim.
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
    const { session, keys, signal } = input
    const { auth, device, page } = session
    const credentialId = device.get().credentialId
    if (!credentialId) throw new WalletError("account.locked", "no session passkey to back up")
    const wallet = await session.wallet.ready()
    const rootRecord = await auth.accountRecord(keys.account.getAddress().toString())
    const { env } = await page.chain.oxideEnv.read()
    const owner = predictAccountAddressLocally(
      env.factory as Address,
      deriveBootstrapKey(keys.secretKey).address,
    )
    const create = backupCreate(session, {
      userName: input.tag,
      attempt: input.attempt,
      ...(input.choice && { choice: input.choice }),
      ...(rootRecord?.prfAaguid && { signUpAaguid: rootRecord.prfAaguid }),
    })
    const { creation, backup } = await create(
      async (creation) => ({
        creation,
        backup: await sealBackup(creation, {
          owner,
          masterKey: () => new Uint8Array(keys.secretKey.toBuffer()),
          passkey: page.platform.passkey,
        }),
      }),
      signal,
    )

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
      if (input.ticketId)
        stageTicketSignupAccount(w, page.config.rpId, input.ticketId, {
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
      session: page.platform.session.handOff(session, account),
      passkey: {
        ...(creation.created.aaguid && { aaguid: creation.created.aaguid }),
        securityKey: creation.securityKey,
        deviceBound: !creation.created.backupEligible,
      },
    }
  },

  sameManager: (error) =>
    error instanceof BackupPasskeyRefusedError && error.kind === "same-manager",
}
