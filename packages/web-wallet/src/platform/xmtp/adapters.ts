/**
 * Web implementations of the front-core receiver ports (stage-3 inbox): sender-tag resolution over
 * the Registry (always a fresh manifest — the contact cache never vouches for a sender) and
 * store writes over the web stores (requests, contacts). Transfer receive is
 * chain-native (the `transferScan` task), not an XMTP port.
 */

import {
  approvedContactTags,
  contactRowFromEntry,
  incomingRequestToRow,
  isPaymentContactEntry,
  type Contact,
  type IncomingRequestInput,
  type RequestSenderPolicy,
  type Requests,
  type RequestStoreWrites,
  type RequestTagBindingResolver,
} from "@obsidion/front-core"

/** The book, read once. */
type ContactReads = { all(): Promise<readonly Contact[]> }

/**
 * Sender lookup for the request receiver: a tag's Registry bootstrap address, always over a fresh
 * manifest. Tag not resolvable → null (skip); transport throw propagates so the receiver defers.
 */
export function createRequestBindingResolver(
  verify: (tag: string) => Promise<{ xmtpAddress?: string } | null>,
): RequestTagBindingResolver {
  return {
    async resolveXmtpBinding(tag: string): Promise<string | null> {
      const record = await verify(tag)
      return record?.xmtpAddress ?? null
    },
  }
}

/** With the Settings toggle off, only contacts the user added may send requests. */
export function createRequestSenderPolicy(
  contacts: ContactReads,
  allowNonContacts: () => boolean,
): RequestSenderPolicy {
  return {
    async admitsRequester(tag: string): Promise<boolean> {
      if (allowNonContacts()) return true
      const rows = (await contacts.all()).filter(isPaymentContactEntry).map(contactRowFromEntry)
      return approvedContactTags(rows).has(tag.toLowerCase())
    },
  }
}

/** Receiver writes over the requests store, via the shared row mapping. */
export function createRequestStoreWrites(
  store: Requests,
  now: () => number = Date.now,
): RequestStoreWrites {
  return {
    findById: async (requestId: string) => (await store.get(requestId)) ?? null,
    addIncomingRequest: (input: IncomingRequestInput) =>
      store.addIfAbsent(incomingRequestToRow(input, now())),
    decline: (requestId) => store.decline(requestId),
  }
}
