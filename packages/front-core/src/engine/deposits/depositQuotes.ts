/** The deposit quotes: the fee and cap of the row a token settles on, for an intent. */
import type { Address } from "viem"
import type { SipaIntentName } from "@obsidion/core/oxide"
import type { Query, QueryFactory } from "../runtime/query"
import {
  loadDepositDisplayFacts,
  type DepositDisplayFacts,
  type DepositTokenFacts,
} from "./depositTokens"

type Key = [token: Address, intent: SipaIntentName]

/** The quote of the row `token` settles on for `intent`. */
export type DepositQuotes = Query<Key, DepositDisplayFacts>

/** The quotes the deposit screen and the bridge-in sheet show, read again on every read. */
export function depositQuotes(query: QueryFactory, facts: DepositTokenFacts): DepositQuotes {
  return query<Key, DepositDisplayFacts>("depositQuote", {
    load: (token, intent) => loadDepositDisplayFacts(facts, { settlesIn: token }, intent),
    stale: 0,
  })
}
