import type { EngineContact, EngineL1Wallet } from "@obsidion/mobile-engine/protocol"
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
