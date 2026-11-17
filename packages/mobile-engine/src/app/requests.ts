// The account's payment requests, as the app lists them: front-core's lists, in the bridge's words.
import {
  buildRequestShareUrl,
  createClock,
  derived,
  normalizeTag,
  payerApprovals,
  requestMoney,
  selectContactDirectory,
  selectRequestLists,
  validateAddress,
  type Contacts,
  type ListedRequest,
  type PaymentRequest,
  type ReadonlyStore,
  type RecordSet,
  type Requests,
  type Task,
  type TokenTransaction,
  type Transaction,
} from "@obsidion/front-core"
import type { Counterparty, EngineRequest, EngineRequestLists } from "../protocol"

/** An unpaid request expires on wall time. */
const CLOCK_MS = 60_000

export interface AccountRequests {
  list: ReadonlyStore<EngineRequestLists>
  /** Makes the payer of each request the account made a full contact, once it paid. */
  approvals: Task
}

export interface RequestsDeps {
  requests: Requests
  /** The rows carrying a request id, which name who paid. */
  paying: ReadonlyStore<RecordSet<Transaction>>
  contacts: Pick<Contacts, "view" | "approveAutoAdded">
  now: () => number
  /** Where the account's links point. */
  linkOrigin: string
  /** The account's name, for a link stored without its requester's. */
  tag?: string
}

export function openRequestLists(deps: RequestsDeps): AccountRequests {
  const share = (request: PaymentRequest) =>
    buildRequestShareUrl(request, deps.tag ?? "", deps.linkOrigin)
  const list = derived(
    [
      deps.requests.view,
      deps.requests.loaded,
      deps.paying,
      deps.contacts.view,
      createClock(CLOCK_MS, deps.now),
    ] as const,
    (records, loaded, paying, book, now): EngineRequestLists => {
      const { contacts, hydrated, failed } = selectContactDirectory(book)
      const lists = selectRequestLists(
        { records, loaded },
        { rows: contacts, hydrated, failed },
        paying.records,
        now,
      )
      const item = (listed: ListedRequest) => engineRequest(listed, share)
      return { ...lists, sent: lists.sent.map(item), received: lists.received.map(item) }
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  )
  return {
    list,
    approvals: payerApprovals({
      requests: deps.requests,
      paying: deps.paying,
      contacts: deps.contacts,
    }),
  }
}

/** Who sent the transfer that paid a request. */
function payerOf({ from, senderL2Address }: TokenTransaction): Counterparty {
  const named = from && !validateAddress(from)
  const tag = named ? normalizeTag(from) : null
  const address = senderL2Address ?? (from && !named ? from : undefined)
  return { ...(tag && { tag }), ...(address && { address }) }
}

/** A listed request in the bridge's words. `share` builds the link of one the account made. */
export function engineRequest(
  { request, state, fromNonContact, paidBy }: ListedRequest,
  share: (request: PaymentRequest) => string | null,
): EngineRequest {
  const kind = request.kind === "link" ? "link" : "contact"
  const { atomic, decimals } = requestMoney(request)
  const url = request.direction === "outgoing" && kind === "link" ? share(request) : null
  return {
    id: request.id,
    direction: request.direction,
    kind,
    ...(request.contactTag && { tag: request.contactTag }),
    amount: { atomic: atomic.toString(), decimals },
    ...(request.note && { note: request.note }),
    status: state,
    createdAt: request.createdAt,
    ...(request.expiresAt !== undefined && { expiresAt: request.expiresAt }),
    ...(url && { url }),
    ...(request.shortLink && { shortUrl: request.shortLink }),
    ...(paidBy && { payer: payerOf(paidBy) }),
    ...(request.remindedAt !== undefined && { remindedAt: request.remindedAt }),
    ...(fromNonContact && { fromNonContact: true as const }),
  }
}
