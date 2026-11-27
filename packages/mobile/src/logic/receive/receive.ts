import type { EngineDeposit } from "@obsidion/mobile-engine/protocol"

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
