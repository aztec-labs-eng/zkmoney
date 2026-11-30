import { WalletError } from "@obsidion/core/errors"
import type { BackupKeyCreation } from "@obsidion/core/types"
import {
  deriveBootstrapKey,
  pubkeyToR1KeyArg,
  stageTicketSignupAccount,
  type OnboardingKeys,
  type Session,
} from "@obsidion/front-core/headless"
import { backupKeyPayload, predictAccountAddressLocally, type ObsidionAccount } from "@obsidion/sdk"
import { bytesToHex, type Address } from "viem"
import { rerootDeps, type RerootSession } from "./backupFlowDeps"
import { sealBackup } from "./backupPasskeyAdd"
import { moveToPasskeySet } from "./rerootToPasskeySet"

/**
 * A sign-up's backup passkey: created and sealed as a Settings add does, then the one-key account
 * moves to the two-key set before its claim, so the registration installs both passkeys. A passkey
 * whose credential id no backup key can carry ends the add before anything is written: the
 * registration's install would refuse it on every try, with the account already on the set.
 */
export async function addSignupBackup<C extends BackupKeyCreation>(input: {
  session: RerootSession
  keys: OnboardingKeys
  tag: string
  /** The payment link a ticket signup is bound to; the two-key account's binding commits with it. */
  ticketId?: string
  signal: AbortSignal
  /** Creates the backup passkey, hands it to `save` and reports the attempt once `save` settles. */
  create<T>(save: (creation: C) => Promise<T>, signal?: AbortSignal): Promise<T>
  /** The bytes of a backup passkey's base64url credential id. */
  credentialIdBytes(credentialId: string): Uint8Array
}): Promise<{ account: ObsidionAccount; session: Session; creation: C }> {
  const { session, keys, tag, ticketId, signal } = input
  const { auth, device, page } = session
  const credentialId = device.get().credentialId
  if (!credentialId) throw new WalletError("account.locked", "no session passkey to back up")
  const wallet = await session.wallet.ready(signal)
  const oneKeyAddress = keys.account.getAddress().toString()
  const rootRecord = await auth.accountRecord(oneKeyAddress)
  const { env } = await page.chain.oxideEnv.read(signal)
  const owner = predictAccountAddressLocally(
    env.factory as Address,
    deriveBootstrapKey(keys.secretKey).address,
  )
  const { creation, backup } = await input.create(async (creation) => {
    const backup = await sealBackup(creation, {
      owner,
      masterKey: () => new Uint8Array(keys.secretKey.toBuffer()),
      passkey: page.platform.passkey,
    })
    // The key the registration installs for the backup: an id it can't carry refuses here.
    backupKeyPayload({
      pubkey: pubkeyToR1KeyArg(backup.pubkeyHex),
      credentialId: bytesToHex(input.credentialIdBytes(backup.credentialId)),
      envelope: `0x${backup.envelopeHex}`,
    })
    return { creation, backup }
  }, signal)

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
  const account = await moveToPasskeySet(deps, { backup, owner })
  return { account, session: page.platform.session.handOff(session, account), creation }
}
