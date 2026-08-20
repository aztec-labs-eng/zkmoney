import { Fr } from "@aztec/aztec.js/fields"
import { deriveMasterMessageSigningSecretKey } from "@aztec/stdlib/keys"
import type { Account } from "@aztec/aztec.js/account"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"

/**
 * The deploy admin: an initializerless Schnorr account — no deploy tx, address derived from
 * (secret, salt 0, message-signing key). One derivation shared by everything that acts as this
 * admin (deploy, jwk-cron, operator scripts); it must mirror the accounts spec in src/deploy.ts,
 * which is what `@aztec/aztec/deploy` derives for the same secret.
 */
export async function getDeployAdminAccount(
  wallet: ObsidionWalletBackend,
  secret: Fr,
): Promise<Account> {
  const { account } = await wallet.createAdminAccount(
    secret,
    Fr.ZERO,
    deriveMasterMessageSigningSecretKey(secret),
    undefined,
    true,
  )
  return account
}
