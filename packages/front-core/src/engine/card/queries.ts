import {
  cardApplicationsSchema,
  cardDisputesSchema,
  type CardApplications,
  type CardDisputes,
  cardHistorySchema,
  cardStateSchema,
  type CardHistorySnapshot,
  type CardStateSnapshot,
} from "./state"
import type { QueryFactory } from "../runtime/query"
import { cardOperationStatusSchema, type CardSession, type createCardGateway } from "./gateway"
import type { Service } from "../runtime/service"

/** Authenticated reads stay in Queries. A failed refresh keeps its previous snapshot and error. */
export function createCardQueries(
  query: QueryFactory,
  gateway: ReturnType<typeof createCardGateway>,
  session: Service<CardSession>,
) {
  const needs = { session }
  const state = query<[], CardStateSnapshot, typeof needs>("card.state", {
    needs,
    load: (signal, { session }) => gateway.read("/card/state", session, cardStateSchema, signal),
    poll: 10_000,
  })()
  const history = query<[], CardHistorySnapshot, typeof needs>("card.history", {
    needs,
    load: (signal, { session }) =>
      gateway.read("/card/history", session, cardHistorySchema, signal),
    poll: 10_000,
  })()
  const operation = query<[string], { status: string }, typeof needs>("card.operation", {
    needs,
    load: (id, signal, { session }) =>
      gateway.read(`/card/operations/${id}`, session, cardOperationStatusSchema, signal),
    poll: 5_000,
    final: (value) => ["confirmed", "complete", "rejected", "cancelled"].includes(value.status),
  })
  const applications = query<[], CardApplications, typeof needs>("card.applications", {
    needs,
    load: (signal, { session }) =>
      gateway.read("/card/applications", session, cardApplicationsSchema, signal),
  })()
  const disputes = query<[], CardDisputes, typeof needs>("card.disputes", {
    needs,
    load: (signal, { session }) =>
      gateway.read("/card/disputes", session, cardDisputesSchema, signal),
  })()
  return { state, history, operation, applications, disputes }
}
