/** Who the card services take the caller to be, apart from the adapter so that the rule has its own test. */
import { WalletError } from "@obsidion/core/errors"

/**
 * The headers that prove the caller of a cardholder API request. Only the local sandbox names its
 * caller in a header, `Authorization: Sandbox <account address>`, and only a sandbox profile sets
 * `sandbox`. A deployment has no authenticator yet, so the wallet sends no caller header there.
 */
export function cardholderAuthorization(
  sandbox: boolean,
  caller: string | undefined,
): Record<string, string> {
  if (!sandbox) return {}
  if (!caller) throw new WalletError("account.locked", "no account for the sandbox caller")
  return { Authorization: `Sandbox ${caller}` }
}

/**
 * The proof the sandbox's false KYC verifier accepts (`PROOF` of the card repo's cardholder-api
 * test fixture). Only a sandbox profile reaches it; the sandbox contract test checks it still holds.
 */
export const SANDBOX_KYC_PROOF = "valid-proof-of-the-api-fixture"
