import { LEGACY_WALLET_TOKEN_SYMBOLS, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { Asset } from "../types/tokens"

/**
 * Which symbols count as this token. Defaults to the shipped identity; callers pass an
 * override only in tests, where "stale symbol vs live symbol" cannot be expressed with the
 * ambient one — mid-rename the outgoing symbol is briefly both.
 */
export type TokenIdentity = {
  current: string
  legacy: readonly string[]
}

const SHIPPED_IDENTITY: TokenIdentity = {
  current: WALLET_TOKEN_SYMBOL,
  legacy: LEGACY_WALLET_TOKEN_SYMBOLS,
}

/** Display names older rows carry instead of a recognizable symbol. */
const LEGACY_NAME_FRAGMENTS = ["usdc", "usd coin"]

/** True for the current symbol and every name this token has previously shipped under. */
export function isWalletTokenSymbol(
  symbol: string | undefined | null,
  identity: TokenIdentity = SHIPPED_IDENTITY,
): boolean {
  if (!symbol) return false
  const upper = symbol.toUpperCase()
  if (upper === identity.current.toUpperCase()) return true
  return identity.legacy.some((alias) => alias.toUpperCase() === upper)
}

/**
 * The asset the wallet should spend and display, or null when it cannot be identified.
 *
 * Keyed on the active token address rather than the symbol, because canonicalization gives a
 * retained stale row and the live row the same symbol — at which point symbol comparison
 * cannot tell them apart and ordering decides, silently.
 *
 * With no active address (balances hydrate from cache before the wallet initializes) it
 * resolves a lone candidate and otherwise returns null. Guessing there can pin a stale
 * balance on screen for as long as initialization keeps failing.
 */
export function selectWalletAsset(
  assets: Asset[] | null | undefined,
  activeAddress: string | null | undefined,
  identity: TokenIdentity = SHIPPED_IDENTITY,
): Asset | null {
  if (!assets?.length) return null

  const candidates = assets.filter((a) => isWalletTokenSymbol(a.symbol, identity))
  if (candidates.length === 0) return null

  if (activeAddress) {
    const target = activeAddress.toLowerCase()
    return candidates.find((a) => a.address.toLowerCase() === target) ?? null
  }

  return candidates.length === 1 ? candidates[0]! : null
}

/**
 * The symbol to show for a record, whatever it was stored or sent as.
 *
 * Records written under an older name are resolved on read rather than migrated — XMTP
 * messages already delivered cannot be rewritten, so resolution is the only mechanism that
 * covers every case. `name` is consulted because some older rows carry a recognizable
 * display name alongside an unrecognizable symbol; bridge records pass a bare symbol.
 */
export function canonicalTokenSymbol<T extends string | undefined | null>(
  symbol: T,
  row?: { name?: string },
  identity: TokenIdentity = SHIPPED_IDENTITY,
): T {
  if (!symbol) return symbol
  if (isWalletTokenSymbol(symbol, identity)) return identity.current as T

  const name = row?.name?.toLowerCase()
  if (name && LEGACY_NAME_FRAGMENTS.some((fragment) => name.includes(fragment))) {
    return identity.current as T
  }

  return symbol
}

/**
 * Rewrite legacy token symbols inside already-assembled prose.
 *
 * Notification descriptions are stored as finished strings ("4 BOLD sent to L1") and the
 * store will not replace an existing entry, so a record written under an older name would
 * otherwise keep it for the life of the install. Canonicalizing at projection time fixes
 * those without rewriting what is stored.
 *
 * Whole-word matches only — a symbol is a standalone token in the sentence, and substring
 * matching would corrupt unrelated words that happen to contain it.
 */
export function canonicalizeTokenSymbolsInText(
  text: string,
  identity: TokenIdentity = SHIPPED_IDENTITY,
): string {
  if (!text) return text
  return identity.legacy.reduce(
    (out, alias) => out.replace(new RegExp(`\\b${alias}\\b`, "g"), identity.current),
    text,
  )
}
