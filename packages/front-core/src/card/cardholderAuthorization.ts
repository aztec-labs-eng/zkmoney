/** Who the card services take the caller to be, apart from the adapter so that the rule has its own test. */
import { WalletError } from "@obsidion/core/errors"

/**
 * The headers that prove the caller to a card sandbox: `Authorization: Sandbox <account address>`.
 * Only a sandbox build sets `sandbox`. The real services take a session of the card auth key
 * instead (`httpCardholder.ts`), so this gives no header for them.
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
 * The proof the false KYC verifier of a card sandbox accepts, and the dev stand-in of the real
 * services (`DEV_KYC_PROOF` of the card repo's `packages/user-proxy/src/kyc.ts`, with
 * `KYC_VERIFIER=dev-fixed-proof`, only on `CARD_ENV=dev`). It proves nothing.
 */
export const DEPLOYED_SANDBOX_KYC_PROOF = "sandbox-proof"
