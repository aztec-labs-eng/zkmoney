import { errorCopy, errorWords as copy } from "@obsidion/front-core"
import { isPasskeyPolicyError } from "@obsidion/passkey-web"

/**
 * What a surface shows for a failure: a `WalletError`'s words, a passkey refusal's own copy, else
 * the generic words. Raw error text never renders.
 */
export function errorMessage(e: unknown): string {
  return errorCopy(e) ?? (isPasskeyPolicyError(e) ? e.message : copy.unknown)
}
