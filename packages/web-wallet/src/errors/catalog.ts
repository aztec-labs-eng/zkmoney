import { walletErrorIn, type ErrorCode } from "@obsidion/core/errors"
import { isPasskeyPolicyError } from "@obsidion/passkey-web"
import copy from "./catalog.copy"

const words: Partial<Record<ErrorCode, string>> = copy

/**
 * What a surface shows for a failure: a `WalletError`'s words, a passkey refusal's own copy, else
 * the generic words. Raw error text never renders.
 */
export function errorMessage(e: unknown): string {
  return errorCopy(e) ?? (isPasskeyPolicyError(e) ? e.message : copy.unknown)
}

/** The copy for the first `WalletError` in `e`'s causes, if its code has any. */
export function errorCopy(e: unknown): string | undefined {
  const found = walletErrorIn(e)
  if (!found) return undefined
  const data = found.data ?? {}
  return words[found.code]?.replace(/\{(\w+)\}/g, (slot, name: string) => data[name] ?? slot)
}
