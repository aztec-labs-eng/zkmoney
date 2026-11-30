import type { ActivityItem, EngineL1Wallet } from "@obsidion/mobile-engine/protocol"
import { chatLines, type ChatLine } from "../contacts/contacts.ts"

/** An Ethereum address as pasted: 0x and 40 hex digits. `quoteWithdrawal` checks its checksum. */
export const isEthAddress = (text: string) => /^0x[0-9a-fA-F]{40}$/.test(text)

/** `0x7a3F…e21C`, as the Paper design's Send to yourself names an address. */
export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`

/** What the app calls a wallet: its name, else its short address. */
export const l1WalletTitle = (l1Wallet: EngineL1Wallet) =>
  l1Wallet.name ?? shortAddress(l1Wallet.address)

/** The saved wallet at `address`, whatever its case. */
export const l1WalletAt = (l1Wallets: readonly EngineL1Wallet[] | undefined, address: string) =>
  l1Wallets?.find((w) => w.address.toLowerCase() === address.toLowerCase())

/** The withdrawals to a wallet and the deposits from it, as its chat shows them. */
export function l1WalletChat(
  items: readonly ActivityItem[],
  address: string,
  now: number,
): ChatLine[] {
  const at = address.toLowerCase()
  return chatLines(
    items.filter(
      (item): item is Extract<ActivityItem, { kind: "withdrawal" | "deposit" }> =>
        (item.kind === "withdrawal" && item.address.toLowerCase() === at) ||
        (item.kind === "deposit" && item.from?.toLowerCase() === at),
    ),
    now,
  )
}
