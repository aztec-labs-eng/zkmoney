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

/**
 * The words of the first `WalletError` in `e`'s causes, its data filled in; undefined when there is
 * none or its code has none.
 */
export function errorCopy(e: unknown): string | undefined {
  const found = walletErrorIn(e)
  if (!found) return undefined
  const data = found.data ?? {}
  return words[found.code]?.replace(/\{(\w+)\}/g, (slot, name: string) => data[name] ?? slot)
}
