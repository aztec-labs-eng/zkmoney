import type { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import { identityRootKey } from "@obsidion/front-core"
import {
  normalizePubkeyHex,
  pubkeyHexOf,
  WebAuthnAlphaAuthProvider,
  type AlphaAuthProvider,
  type ObsidionAccount,
} from "@obsidion/sdk"
import { SessionChangedError } from "./auth/sessionErrors"
import type { WebAlphaAuthService } from "./auth/WebAlphaAuthService"

export type RootSignerAuth = Pick<
  WebAlphaAuthService,
  "sessionKeys" | "accountRecord" | "providerFor"
>

/**
 * The session's master key and the identity's root key, with a signer over the root alone: the
 * session's passkey when it is the root, else one that refuses. An older network's account derives
 * from these, whatever set `account` signs for now, so a backup add or a backup-passkey session
 * finds the same one.
 */
export async function rootSigner(
  account: ObsidionAccount,
  auth: RootSignerAuth,
): Promise<{ secretKey: Fr; root: string; provider: AlphaAuthProvider }> {
  const keys = await auth.sessionKeys()
  if (!keys) throw new WalletError("account.locked")
  if (keys.authProvider !== account.getAuthProvider()) throw new SessionChangedError()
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
    () =>
      Promise.reject(
        new WalletError("invariant", "only the first passkey signs on an older network"),
      ),
    [root],
  )
}
