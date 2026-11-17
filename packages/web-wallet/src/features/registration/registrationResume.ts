/** The unlocked session's keys. */
import type { ObsidionWallet } from "@obsidion/sdk"

import type { Session } from "../../session/session"
import type { OnboardingKeys } from "../../session/account"

/** The unlocked session's keys without a ceremony; undefined while locked. */
export async function unlockedSessionKeys(
  session: Pick<Session, "auth">,
  wallet: ObsidionWallet,
): Promise<OnboardingKeys | undefined> {
  const keys = await session.auth.sessionKeys()
  if (!keys) return undefined
  const { secretKey, authProvider } = keys
  const [x, y] = await authProvider.getPubkeys()
  return {
    account: await wallet.createObsidionAccount(secretKey, authProvider),
    secretKey,
    authProvider,
    pubkeyHex: `0x${Buffer.concat([x, y]).toString("hex")}`,
  }
}
