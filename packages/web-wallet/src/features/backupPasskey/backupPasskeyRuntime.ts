import type { ObsidionWallet } from "@obsidion/sdk"
import { BrowserPasskeyCeremony } from "@obsidion/passkey-web"
import type { Address } from "viem"
import { unavailableBackupCreation } from "../../platform/auth/backupCreation"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { loadWalletIdentity } from "../identity/walletIdentity"
import type { BackupAddDeps } from "./backupPasskeyAdd"
import { getBackupRotationStore } from "./backupRotationStore"
import { demoRotation } from "./demoRotation"

/** One id per load of the page: the life of the wallet its sends are seeded under. */
const WALLET_LIFE = crypto.randomUUID()

/**
 * The name the backup passkey is created under: the account's tag, or a short form of the owner
 * for an identity without one. Either fits the user handle's name budget.
 */
export function backupUserName(handle: string | undefined, owner: Address): string {
  return handle || `${owner.slice(0, 6)}…${owner.slice(-4)}`
}

/**
 * The add's dependencies for the signed-in session and the account the record names: the session
 * key is the root key, the auth service creates the passkey and derives the two-key address, the
 * page's store keeps the record, and the rotation's account steps run on the demo walk-through.
 * Nothing here reads the account's key list, so a saved record can be acted on without it. The
 * add attempt is not reported.
 */
export async function buildBackupAddDeps(input: {
  wallet: ObsidionWallet
  owner: Address
}): Promise<BackupAddDeps> {
  const auth = getAuthService()
  const keys = await auth.sessionKeys()
  if (!keys) throw new Error("wallet locked")
  const rootPubkeyHex = (await keys.authProvider.getPubkeys())
    .map((part) => part.toString("hex"))
    .join("")
  const userName = backupUserName(loadWalletIdentity()?.handle, input.owner)
  const { steps, settlement } = demoRotation({
    deriveAddress: async (pubkeys) =>
      (await input.wallet.deriveAccountAddress(keys.secretKey, pubkeys)).toString(),
  })
  return {
    owner: input.owner,
    masterKey: () => new Uint8Array(keys.secretKey.toBuffer()),
    rootPubkeyHex,
    create: (ceremony, observe, signal) =>
      auth.createBackupPasskey(unavailableBackupCreation, ceremony, {
        userName,
        observe,
        ...(signal ? { signal } : {}),
      }),
    track: (run) => run(new BrowserPasskeyCeremony(), () => {}),
    store: getBackupRotationStore(),
    steps,
    settlement,
    session: WALLET_LIFE,
  }
}
