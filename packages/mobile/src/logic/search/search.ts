import type { EngineContact, EngineL1Wallet } from "@obsidion/mobile-engine/protocol"
import type { SearchSetting } from "@obsidion/wallet-features/search/search"
import { l1WalletsNamed } from "../withdraw/withdraw.ts"

/**
 * The tag an example send names: the newest the account paid or was paid by, else the newest
 * contact, since the book keeps them in the order they joined.
 */
export function exampleTag(
  contacts: readonly EngineContact[],
  recent: readonly string[] | undefined,
): string | undefined {
  return recent?.find((tag) => contacts.some((c) => c.tag === tag)) ?? contacts.at(-1)?.tag
}

/** The name an example withdrawal types: the first saved wallet's that a typed name finds again. */
export function exampleL1WalletName(l1Wallets: readonly EngineL1Wallet[]): string | undefined {
  return l1Wallets.find((w) => w.name && l1WalletsNamed(l1Wallets, w.name).includes(w))?.name
}

/**
 * Whether a change of a field's text pasted something: it put more than one character in at once,
 * over a selection or not. Text typed or deleted key by key never counts, so a link half typed
 * can't open what the whole link would.
 */
export function isPaste(before: string, after: string): boolean {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let end = 0
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++
  return after.length - start - end > 1
}

/**
 * The settings a query found that the search offers. The demo has no account to log out of, so its
 * search leaves Log out out, as its menu offers Leave demo instead.
 */
export function settingsOffered(
  found: readonly SearchSetting[],
  { logOut }: { logOut: boolean },
): SearchSetting[] {
  return found.filter((setting) => logOut || setting !== "logOut")
}
