import type { EngineDeposit } from "@obsidion/mobile-engine/protocol"
import type { WalletAccount } from "../engineClient/engineClient.ts"

/**
 * The account has had no money yet: a $0 balance and no activity, both read in full. A new account's
 * @tag registers with its first deposit, so until then Receive is Add money, and Wallet says to start
 * there.
 */
export function unfunded(account: WalletAccount | undefined) {
  const { balance, activity } = account ?? {}
  return (
    !!balance?.complete &&
    BigInt(balance.atomic) === 0n &&
    !!activity?.complete &&
    activity.items.length === 0
  )
}

/** The account has money, or has moved some: a balance above $0, or anything in its activity. */
export function funded(account: WalletAccount | undefined) {
  const { balance, activity } = account ?? {}
  return (!!balance && BigInt(balance.atomic) > 0n) || !!activity?.items.length
}

/**
 * Where the account's deposit on its way stands, if one is: still moving, or added and not yet in
 * the balance. Before the first money, Wallet follows it.
 */
export function onItsWay(deposits: readonly EngineDeposit[] | undefined) {
  const moving = deposits?.find(({ stage }) => stage === "arriving" || stage === "added")
  return moving?.stage as "arriving" | "added" | undefined
}

/**
 * The build offers Add money's Connect wallet path. Off unless `EXPO_PUBLIC_CONNECT_WALLET=true` at
 * build time, and then Add money offers the deposit address alone.
 */
export const CONNECT_WALLET = process.env.EXPO_PUBLIC_CONNECT_WALLET === "true"

/** What the deposit address page shows. Before the first copy, the address to copy. */
export type DepositView = "copy" | EngineDeposit["stage"]

export function depositView(copied: boolean, deposit: EngineDeposit | undefined): DepositView {
  const stage = deposit?.stage ?? "waiting"
  return stage === "waiting" && !copied ? "copy" : stage
}

/**
 * The build lets Add money's network change. Off unless `EXPO_PUBLIC_OTHER_NETWORKS=true` at build
 * time, and then Ethereum is the only network.
 */
export const OTHER_NETWORKS = process.env.EXPO_PUBLIC_OTHER_NETWORKS === "true"

/**
 * The networks Add money lists. Only Ethereum takes a deposit address: the rest add money through a
 * connected wallet.
 */
// ponytail: a fixed list; take the bridge's routes when Connect wallet lands.
export const NETWORKS = ["ethereum", "arbitrum", "base", "optimism", "polygon"] as const

export type Network = (typeof NETWORKS)[number]

/** The tokens whose symbol or name holds the search, in either case. */
export function searchTokens<T extends { symbol: string; name: string }>(
  tokens: T[],
  query: string,
) {
  const q = query.trim().toLowerCase()
  return tokens.filter((t) => `${t.symbol} ${t.name}`.toLowerCase().includes(q))
}

/**
 * An address split as the web wallet's L1 addresses are, and as MetaMask splits them: the first 7
 * characters (with `0x`) and the last 5 stand out. A value too short to split is all `head`.
 */
export function addressParts(address: string) {
  if (address.length <= 12) return { head: address, middle: "", tail: "" }
  return { head: address.slice(0, 7), middle: address.slice(7, -5), tail: address.slice(-5) }
}
