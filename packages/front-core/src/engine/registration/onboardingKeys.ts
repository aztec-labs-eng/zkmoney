import type { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import type { AlphaAuthProvider, ObsidionAccount } from "@obsidion/sdk"
import { pubkeyHexFrom } from "../../oxide/oxideWebAuthn"

export interface OnboardingKeys {
  account: ObsidionAccount
  secretKey: Fr
  authProvider: AlphaAuthProvider
  pubkeyHex: string
}

export interface KeyedSession {
  auth: {
    sessionKeys(): Promise<{ secretKey: Fr; authProvider: AlphaAuthProvider } | undefined>
  }
}

const signsFor = (keys: { authProvider: AlphaAuthProvider }, account: ObsidionAccount) =>
  account.getAuthProvider() === keys.authProvider

export async function sessionOwnsAccount(
  session: KeyedSession,
  account: ObsidionAccount,
): Promise<boolean> {
  const keys = await session.auth.sessionKeys()
  return keys !== undefined && signsFor(keys, account)
}

export async function collectOnboardingKeys(
  session: KeyedSession,
  account: ObsidionAccount,
): Promise<OnboardingKeys> {
  const keys = await session.auth.sessionKeys()
  if (!keys) throw new WalletError("account.locked", "no session keys to continue onboarding")
  if (!signsFor(keys, account))
    throw new WalletError(
      "account.sessionChanged",
      "the session changed while the passkey prompt was open",
    )
  const { secretKey, authProvider } = keys
  const [x, y] = await authProvider.getPubkeys()
  return { account, secretKey, authProvider, pubkeyHex: pubkeyHexFrom(x, y) }
}
