/** The deposit quotes: the fee and cap of the row a token settles on, for an intent and a rail. */
import type { Address } from "viem"
import type { SipaIntentName } from "@obsidion/core/oxide"
import { WalletError } from "../errors"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import type { VerifiedRoutes } from "../verified/verifiedRoutes"
import {
  loadDepositDisplayFacts,
  type DepositDisplayFacts,
  type DepositQuoteFacts,
  type DepositTokenOption,
} from "./depositTokens"

/** The rail a quote is for: the plain row, or the verified factory's. */
export type DepositQuoteRail = "plain" | "verified"

/**
 * The quote of the row `token` settles on for `intent`, on `rail`, the plain one by default. On the
 * verified rail `token` is the coin sent, as a verified address swaps nothing.
 */
export type DepositQuotes = (
  token: Address,
  intent: SipaIntentName,
  rail?: DepositQuoteRail,
) => QueryEntry<DepositDisplayFacts>

/** Reads the verified rail's routes; undefined while no bridge takes verified deposits. */
export type VerifiedRoutesRead = (signal?: AbortSignal) => Promise<VerifiedRoutes | undefined>

/**
 * `loadDepositDisplayFacts` on `rail`. A verified quote needs a bridge that takes verified
 * deposits, and its `token` is the coin sent: a verified address swaps nothing, so the quote
 * refuses any coin but its route's own.
 */
export async function loadRailDisplayFacts(
  facts: DepositQuoteFacts,
  token: Pick<DepositTokenOption, "settlesIn"> | undefined,
  intent: SipaIntentName,
  rail: DepositQuoteRail,
  routes: VerifiedRoutesRead,
  signal?: AbortSignal,
): Promise<DepositDisplayFacts> {
  if (rail === "plain") return loadDepositDisplayFacts(facts, token, intent)
  const verified = await routes(signal)
  if (!verified) throw new WalletError("config.invalid", "no bridge takes verified deposits")
  return loadDepositDisplayFacts(facts, token, intent, verified)
}

/** The quotes the deposit screen and the bridge-in sheet show, read again on every read. */
export function depositQuotes(
  query: QueryFactory,
  facts: DepositQuoteFacts,
  routes: VerifiedRoutesRead,
): DepositQuotes {
  const quote = query<[Address, SipaIntentName, DepositQuoteRail], DepositDisplayFacts>(
    "depositQuote",
    {
      load: (token, intent, rail, signal) =>
        loadRailDisplayFacts(facts, { settlesIn: token }, intent, rail, routes, signal),
      stale: 0,
    },
  )
  return (token, intent, rail = "plain") => quote(token, intent, rail)
}
