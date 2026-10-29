import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import copy from "./catalog.copy"

const words: Partial<Record<ErrorCode, string>> = copy

/** The words for a `WalletError`'s code; undefined for any other error and for a code with none. */
export function errorCopy(e: unknown): string | undefined {
  return e instanceof WalletError ? words[e.code] : undefined
}
