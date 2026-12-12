import type { QueryEntry, QueryFactory } from "../runtime/query"
import type {
  ApplicationStatus,
  CardClient,
  CardHistory,
  CardRow,
  VaultSummary,
} from "./cardClient"

const VAULT_POLL_MS = 15_000
const CARDS_POLL_MS = 20_000
const HISTORY_POLL_MS = 30_000
const APPLICATION_POLL_MS = 10_000
const CHAIN_POLL_MS = 30_000

/** What the Vault itself says, read through the PXE: the Card System's view lags the chain. */
export interface VaultChainState {
  owner: string
  pendingOwner: string
  /** Unix seconds from which `pendingOwner` owns the Vault; 0 when none is pending. */
  ownerAt: number
  principal: bigint
  credit: bigint
  /** The amount of an open independent withdrawal; 0 when none. */
  exitAmount: bigint
  /** Unix seconds from which `completeExit` pays. */
  exitAt: number
}

/** The fields of the Vault's `get_state` this reads, as the contract names them. */
export type VaultStateFields = Record<string, { toString(): string } | bigint | boolean>

export function vaultChainState(read: VaultStateFields): VaultChainState {
  const text = (k: string) => String(read[k] ?? "")
  const big = (k: string) => BigInt(text(k) || "0")
  return {
    owner: text("owner"),
    pendingOwner: text("pending_owner"),
    ownerAt: Number(big("owner_at")),
    principal: big("principal"),
    credit: big("credit"),
    exitAmount: big("exit_amount"),
    exitAt: Number(big("exit_at")),
  }
}

/**
 * The card's remote values, each read while a screen shows it. A new Vault change, card or
 * purchase shows after a poll, so a flow that changes one calls `refresh()` on its entry.
 */
export interface CardQueries {
  application: QueryEntry<{ status: ApplicationStatus }>
  cards: QueryEntry<CardRow[]>
  vault: QueryEntry<VaultSummary>
  history: QueryEntry<CardHistory>
  chain: QueryEntry<VaultChainState>
}

export function cardQueries(
  query: QueryFactory,
  client: CardClient,
  readChain: () => Promise<VaultChainState>,
): CardQueries {
  const entry = <T>(name: string, poll: number, load: () => Promise<T>) =>
    query<[], T>(name, { load: () => load(), poll })()
  return {
    application: entry("cardApplication", APPLICATION_POLL_MS, () => client.application()),
    cards: entry("cardCards", CARDS_POLL_MS, () => client.cards()),
    vault: entry("cardVault", VAULT_POLL_MS, () => client.vault()),
    history: entry("cardHistory", HISTORY_POLL_MS, () => client.history()),
    chain: entry("cardChain", CHAIN_POLL_MS, readChain),
  }
}
