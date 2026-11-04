/**
 * Storage migration: the token rows older builds kept in one blob of `[address, token]` pairs.
 * Remove when no supported build older than the one that writes `acct/tokens` v1 remains.
 */
import type { Token } from "@obsidion/sdk"
import type { Write } from "../engine/database"
import { WalletError } from "../engine/errors"
import { encodeRecord } from "../engine/persistentStore"

export const TOKENS_STORAGE_KEY = "obsidion_tokens"

function isPair(item: unknown): item is [string, Token] {
  if (!Array.isArray(item) || item.length !== 2) return false
  const [key, t] = item as [unknown, Record<string, unknown> | null]
  return (
    typeof key === "string" &&
    !!t &&
    typeof t === "object" &&
    typeof t.address === "string" &&
    typeof t.name === "string" &&
    typeof t.symbol === "string" &&
    Number.isInteger(t.decimals) &&
    (t.decimals as number) >= 0 &&
    (t.logo === undefined || typeof t.logo === "string") &&
    key === t.address
  )
}

/**
 * Version 1 carries the blob's rows, the last of one address winning. A blob with any invalid pair
 * carries nothing: the session seeds the wallet token's row again once the token builds. The blob
 * stays for one release.
 */
export async function migrateTokens(
  from: number | undefined,
  w: Write,
  prefix: string,
): Promise<void> {
  if (from !== undefined) throw new WalletError("invariant", `tokens: unknown version ${from}`)
  const raw = await w.get(TOKENS_STORAGE_KEY)
  if (raw === undefined) return
  let pairs: unknown
  try {
    pairs = JSON.parse(raw)
  } catch {
    return // the decode boundary: an unreadable blob carries nothing
  }
  if (!Array.isArray(pairs) || !pairs.every(isPair)) return
  for (const [address, token] of pairs) w.put(`${prefix}/${address}`, encodeRecord(token))
}
