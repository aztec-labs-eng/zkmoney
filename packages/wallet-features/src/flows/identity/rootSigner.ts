import type { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import { identityRootKey, type SourceChainKeys } from "@obsidion/front-core/headless"
import {
  normalizePubkeyHex,
  pubkeyHexOf,
  WebAuthnAlphaAuthProvider,
  type AlphaAuthProvider,
  type ObsidionAccount,
} from "@obsidion/sdk"

export async function rootSigner(
  account: ObsidionAccount,
  auth: SourceChainKeys,
): Promise<{ secretKey: Fr; root: string; provider: AlphaAuthProvider }> {
  const keys = await auth.sessionKeys()
  if (!keys) throw new WalletError("account.locked")
  if (keys.authProvider !== account.getAuthProvider())
    throw new WalletError(
      "account.sessionChanged",
      "the session changed while the passkey prompt was open",
    )
  const own = normalizePubkeyHex(await pubkeyHexOf(keys.authProvider))
  const record = await auth.accountRecord(account.getAddress().toString())
  if (!record) return { secretKey: keys.secretKey, root: own, provider: keys.authProvider }
  const root = identityRootKey(record)
  if (!root) throw new WalletError("invariant", "the account's record names no root key")
  const signs = own === root && normalizePubkeyHex(record.pubkey) === root
  const provider = signs
    ? auth.providerFor({ credentialId: record.credentialId, pubkeyHex: root, passkeys: [root] })
    : refusing(root)
  return { secretKey: keys.secretKey, root, provider }
}

function refusing(root: string): AlphaAuthProvider {
  const bytes = Buffer.from(root, "hex")
  return new WebAuthnAlphaAuthProvider(
    bytes.subarray(0, 32),
    bytes.subarray(32, 64),
    () => Promise.reject(new WalletError("backupPasskey.firstPasskeyRequired")),
    [root],
  )
}
