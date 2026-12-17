import type {
  ActivityItem,
  EngineContacts,
  EngineL1Wallet,
  L1WalletName,
  WithdrawCoin,
  WithdrawNetwork,
  WithdrawSpeedOffer,
} from "@obsidion/mobile-engine/protocol"
import type { SpeedOfferSnapshot } from "@obsidion/wallet-features/withdraw/speedChoice"
import { cents } from "../amount/amount.ts"
import { chatLines, type ChatLine } from "../contacts/contacts.ts"

/** An Ethereum address as pasted: 0x and 40 hex digits. `quoteWithdrawal` checks its checksum. */
export const isEthAddress = (text: string) => /^0x[0-9a-fA-F]{40}$/.test(text)

/**
 * The coin a withdrawal arrives as: the one picked while the address takes it, else the first the
 * page offers, which is its default. DAI until the page answers, and none when it offers none.
 */
export const withdrawCoin = (
  offered: readonly WithdrawCoin[] | undefined,
  picked?: WithdrawCoin,
): WithdrawCoin | undefined =>
  !offered ? "DAI" : picked && offered.includes(picked) ? picked : offered[0]

/** Turns the JSON-bridged `WithdrawSpeedOffer` into wallet-features' bigint `SpeedOfferSnapshot`. */
export function speedOfferSnapshot(
  offer: WithdrawSpeedOffer | undefined,
): SpeedOfferSnapshot | undefined {
  if (!offer) return undefined
  return {
    loading: offer.loading,
    standardEtaSeconds: offer.standardEtaSeconds,
    ...(offer.faster && {
      faster: {
        proverTip: BigInt(offer.faster.proverTip),
        etaSeconds: offer.faster.etaSeconds,
        settled: offer.faster.settled,
      },
    }),
  }
}

/**
 * Whether the account's cent-floored spendable balance exceeds `baseFee + proverTip`, as PaySheet's
 * whole-cent amount input requires (`checkAmount` in pay.ts). Undefined while balance, baseFee, or
 * tip is unknown, so an unread quote blocks nothing.
 */
export function coversWithdrawalTip(
  balance: { atomic: string; decimals: number } | undefined,
  baseFee: bigint | undefined,
  proverTip: bigint | undefined,
): boolean | undefined {
  if (balance === undefined || baseFee === undefined || proverTip === undefined) return undefined
  return (
    cents(balance.atomic, balance.decimals) * BigInt(`1${"0".repeat(balance.decimals)}`) >
    (baseFee + proverTip) * 100n
  )
}

/**
 * The coin a withdrawal lands as on `network`: the one picked while it lands there, else the first.
 */
export const networkCoin = ({ coins }: WithdrawNetwork, picked?: WithdrawCoin) =>
  coins.find((c) => c.symbol === picked) ?? coins[0]

/** `0x7a3F…e21C`, as the Paper design's Send to a wallet address names an address. */
export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`

/** What the app calls a wallet: its name, else its short address. */
export const l1WalletTitle = (l1Wallet: EngineL1Wallet) =>
  l1Wallet.name ?? shortAddress(l1Wallet.address)

/** The saved wallet at `address`, whatever its case. */
export const l1WalletAt = (l1Wallets: readonly EngineL1Wallet[] | undefined, address: string) =>
  l1Wallets?.find((w) => w.address.toLowerCase() === address.toLowerCase())

/** The wallet at `address` as the app names it: its saved name, else its ENS name. */
export function l1WalletNamed(
  l1Wallets: readonly EngineL1Wallet[] | undefined,
  ensNames: Readonly<Record<string, string>> | undefined,
  address: string,
): EngineL1Wallet {
  const name = l1WalletAt(l1Wallets, address)?.name ?? ensNames?.[address.toLowerCase()]
  return { address, ...(name && { name }) }
}

/** The zero address a token mint reports as a deposit's sender, which is no wallet to save. */
const isZeroAddress = (address: string) => /^0x0{40}$/i.test(address)

/**
 * What a wallet's page saves on its one tap: the wallet under its ENS name, else unnamed. None for a
 * saved wallet or the zero address, and none while the book reads, since saving a saved wallet would
 * rename it.
 */
export function l1WalletToSave(
  contacts: EngineContacts | undefined,
  ensNames: Readonly<Record<string, string>> | undefined,
  address: string,
): L1WalletName | undefined {
  if (!contacts?.complete || isZeroAddress(address) || l1WalletAt(contacts.l1Wallets, address))
    return undefined
  return { address, name: ensNames?.[address.toLowerCase()] ?? "" }
}

/** Letters and digits only, so "etherfi" finds "ether.fi Cash". */
const folded = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")

/** The named wallets whose name holds the typed letters: the one it spells out, then those it starts. */
export function l1WalletsNamed(
  l1Wallets: readonly EngineL1Wallet[],
  typed: string,
): EngineL1Wallet[] {
  const q = folded(typed)
  if (!q) return []
  const named = l1Wallets.flatMap((w) => (w.name ? [{ w, key: folded(w.name) }] : []))
  const rank = (key: string) => (key === q ? 0 : key.startsWith(q) ? 1 : 2)
  return named
    .filter(({ key }) => key.includes(q))
    .sort((a, b) => rank(a.key) - rank(b.key))
    .map(({ w }) => w)
}

/**
 * The query with a saved wallet's name after "to" as one word, as search reads a tag: "send 25 to
 * Meta Test" offers Meta Test as "send 25 to metatest" does. A name no saved wallet holds stays as
 * typed.
 */
export function l1WalletNameAsWord(query: string, l1Wallets: readonly EngineL1Wallet[]): string {
  const typed = /^(.*?\sto\s+)(\S+(?:\s+\S+)+)\s*$/i.exec(query)
  if (!typed || l1WalletsNamed(l1Wallets, typed[2]!).length === 0) return query
  return typed[1] + folded(typed[2]!)
}

/** The one wallet a typed name spells out, as Enter takes it: never a prefix or a tie. */
export function l1WalletSpelled(
  l1Wallets: readonly EngineL1Wallet[],
  typed: string,
): EngineL1Wallet | undefined {
  const q = folded(typed)
  if (!q) return undefined
  const exact = l1Wallets.filter((w) => w.name && folded(w.name) === q)
  return exact.length === 1 ? exact[0] : undefined
}

/**
 * The saved wallets a typed send or withdrawal offers. A withdrawal offers every wallet, or those
 * its name finds, with or without an amount. A send offers only the wallets its name finds, and
 * only once it has an amount, so a send without one stays on tags.
 */
export function l1WalletsOffered(
  l1Wallets: readonly EngineL1Wallet[],
  typed: { withdrawal: boolean; amount?: string | undefined; name?: string | undefined },
): readonly EngineL1Wallet[] {
  const { withdrawal, amount, name } = typed
  if (!withdrawal && amount === undefined) return []
  return name ? l1WalletsNamed(l1Wallets, name) : withdrawal ? l1Wallets : []
}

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
        (item.kind === "withdrawal" && !item.network && item.address.toLowerCase() === at) ||
        (item.kind === "deposit" && item.from?.toLowerCase() === at),
    ),
    now,
  )
}
