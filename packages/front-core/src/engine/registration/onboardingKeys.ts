/**
 * The key material a sponsored batch's claim and subscribe steps sign with, read from the session's
 * auth service once it holds the master secret.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import type { AlphaAuthProvider, ObsidionAccount } from "@obsidion/sdk"
import { pubkeyHexFrom } from "../../oxide/oxideWebAuthn"
import type { PlatformErrors } from "../page/page"

export interface OnboardingKeys {
  account: ObsidionAccount
  secretKey: Fr
  authProvider: AlphaAuthProvider
  /** 0x-prefixed 64-byte (x‖y) passkey R1 pubkey. */
  pubkeyHex: string
}

/** A session whose auth service holds its unlocked keys. */
export interface KeyedSession {
  auth: {
    sessionKeys(): Promise<{ secretKey: Fr; authProvider: AlphaAuthProvider } | undefined>
  }
}

const signsFor = (keys: { authProvider: AlphaAuthProvider }, account: ObsidionAccount) =>
  account.getAuthProvider() === keys.authProvider

/**
 * Whether the session's keys sign for `account`: false while the session is locked, and for an
 * account built for another session (a rotated wallet's previous account).
 */
export async function sessionOwnsAccount(
  session: KeyedSession,
  account: ObsidionAccount,
): Promise<boolean> {
  const keys = await session.auth.sessionKeys()
  return keys !== undefined && signsFor(keys, account)
}

/**
 * Gather the key material the claim + FPC steps need. Call right after
 * `createAccount`, which drove the session's auth service, so the MSK / auth provider are already
 * committed. The pair is the session's, so the account must be too: one built for a session since
 * replaced is refused with the front's `sessionChanged` error.
 */
export async function collectOnboardingKeys(
  session: KeyedSession & {
    page: { platform: { errors: Pick<PlatformErrors, "sessionChanged"> } }
  },
  account: ObsidionAccount,
): Promise<OnboardingKeys> {
  const keys = await session.auth.sessionKeys()
  if (!keys) throw new WalletError("account.locked", "no session keys to continue onboarding")
  if (!signsFor(keys, account)) throw session.page.platform.errors.sessionChanged()
  const { secretKey, authProvider } = keys
  const [x, y] = await authProvider.getPubkeys()
  return { account, secretKey, authProvider, pubkeyHex: pubkeyHexFrom(x, y) }
}
