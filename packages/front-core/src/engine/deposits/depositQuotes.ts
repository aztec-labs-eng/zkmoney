import type { Address } from "viem"
import type { SipaIntentName } from "@obsidion/core/oxide"
import type { Query, QueryFactory } from "../runtime/query"
import {
  loadDepositDisplayFacts,
  type DepositDisplayFacts,
  type DepositTokenFacts,
} from "./depositTokens"

type Key = [token: Address, intent: SipaIntentName]

export type DepositQuotes = Query<Key, DepositDisplayFacts>

export function depositQuotes(query: QueryFactory, facts: DepositTokenFacts): DepositQuotes {
  return query<Key, DepositDisplayFacts>("depositQuote", {
    load: (token, intent) => loadDepositDisplayFacts(facts, { settlesIn: token }, intent),
    stale: 0,
  })
}
