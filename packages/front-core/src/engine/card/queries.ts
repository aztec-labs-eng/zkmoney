import {
  cardHistorySchema,
  cardStateSchema,
  type CardHistorySnapshot,
  type CardStateSnapshot,
} from "./state"
import type { QueryFactory } from "../runtime/query"
import type { CardSession, createCardGateway } from "./gateway"

/** Authenticated reads stay in Queries. A failed refresh keeps its previous snapshot and error. */
export function createCardQueries(
  query: QueryFactory,
  gateway: ReturnType<typeof createCardGateway>,
  session: CardSession,
) {
  const state = query<[], CardStateSnapshot>("card.state", {
    load: async (signal) =>
      cardStateSchema.parse(await gateway.read("/card/state", session, signal)),
    poll: 10_000,
  })()
  const history = query<[], CardHistorySnapshot>("card.history", {
    load: async (signal) =>
      cardHistorySchema.parse(await gateway.read("/card/history", session, signal)),
    poll: 10_000,
  })()
  const operation = query<[string], { status: string }>("card.operation", {
    load: (id, signal) => gateway.read(`/card/operations/${id}`, session, signal),
    poll: 5_000,
    final: (value) => ["confirmed", "complete", "rejected", "unsupported"].includes(value.status),
  })
  return { state, history, operation }
}
