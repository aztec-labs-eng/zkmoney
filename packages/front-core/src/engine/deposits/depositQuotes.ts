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
} from "./depositTokens"

/** The rail a quote is for: the plain row, or the verified factory's. */
export type DepositQuoteRail = "plain" | "verified"

/** The quote of the row `token` settles on for `intent`, on `rail`, the plain one by default. */
export type DepositQuotes = (
  token: Address,
  intent: SipaIntentName,
  rail?: DepositQuoteRail,
) => QueryEntry<DepositDisplayFacts>

/**
 * The quotes the deposit screen and the bridge-in sheet show, read again on every read. `routes`
 * reads the verified rail's routes; undefined while no bridge takes verified deposits.
 */
export function depositQuotes(
  query: QueryFactory,
  facts: DepositQuoteFacts,
  routes: (signal: AbortSignal) => Promise<VerifiedRoutes | undefined> = async () => undefined,
): DepositQuotes {
  const quote = query<[Address, SipaIntentName, DepositQuoteRail], DepositDisplayFacts>(
    "depositQuote",
    {
      load: async (token, intent, rail, signal) => {
        const verified = rail === "verified" ? await routes(signal) : undefined
        if (rail === "verified" && !verified)
          throw new WalletError("config.invalid", "no bridge takes verified deposits")
        return loadDepositDisplayFacts(facts, { settlesIn: token }, intent, verified)
      },
      stale: 0,
    },
  )
  return (token, intent, rail = "plain") => quote(token, intent, rail)
}
