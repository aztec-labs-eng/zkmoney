/**
 * Web implementations of the front-core receiver ports (stage-3 inbox): sender-tag resolution over
 * the Registry (always a fresh manifest — the contact cache never vouches for a sender) and
 * store writes over the web stores (requests, contacts). Transfer receive is
 * chain-native (the `transferScan` task), not an XMTP port.
 */

import { bestEffort } from "@obsidion/core/errors"
import {
  approvedContactTags,
  contactRowFromEntry,
  incomingRequestToRow,
  isPaymentContactEntry,
  tagVouched,
  type Contact,
  type Contacts,
  type ContactsByL2,
  type IncomingRequestInput,
  type RequestSenderPolicy,
  type Requests,
  type RequestStoreWrites,
  type RequestTagBindingResolver,
} from "@obsidion/front-core/headless"

/** The book, read once. */
type ContactReads = { all(): Promise<readonly Contact[]> }

/**
 * Contact lookup + auto-add for transfer attribution. The lookup names only a contact whose tag the
 * Registry vouched for at that address: a scanned code's unconfirmed tag never labels a transfer
 * the scanner files. `registerL2`: a verified counterparty (tag registry-resolved and proven
 * against the on-chain event) is added to the contact book via the idempotent `addOrMergeContact` —
 * an existing colliding row wins unchanged, EXCEPT a `pending-handshake` row, which that method
 * replaces outright. This path skips those, so an unsolicited transfer can never finish a handshake
 * the user is still waiting on. Receives save the row as `autoAdded` so an incoming transfer does
 * not let a stranger bypass the request filter; sends pass `approve: true` to save or promote a
 * full contact.
 */
export function createContactsByL2(
  contacts: ContactReads & Pick<Contacts, "addOrMergeContact">,
): ContactsByL2 {
  return {
    async findByL2Address(addr: string): Promise<{ tag: string; autoAdded?: boolean } | null> {
      const needle = addr.toLowerCase()
      const match = (await bestEffort("contact.unavailable", contacts.all()))?.find(
        (e) =>
          e.tag &&
          (e.addressKind ?? "aztec-l2") === "aztec-l2" &&
          e.address.toLowerCase() === needle &&
          tagVouched(e),
      )
      return match?.tag ? { tag: match.tag, ...(match.autoAdded && { autoAdded: true }) } : null
    },
    async registerL2({
      tag,
      l2Address,
      approve,
    }: {
      tag: string
      l2Address: string
      approve?: boolean
    }): Promise<void> {
      // A stranger who claims a tag the user is mid-handshake with could otherwise take over that
      // contact by sending dust: the merge REPLACES a pending row on a tag/name collision.
      const needle = tag.toLowerCase()
      const entries: readonly Contact[] = (await bestEffort("unknown", contacts.all())) ?? []
      const collidesWithPending = entries.some(
        (e) =>
          (e.addressKind as string | undefined) === "pending-handshake" &&
          ((e.tag ?? "").toLowerCase() === needle || (e.name ?? "").toLowerCase() === needle),
      )
      if (collidesWithPending) return

      await contacts.addOrMergeContact({
        name: tag,
        address: l2Address,
        addressKind: "aztec-l2",
        tag,
        verified: true,
        ...(!approve && { autoAdded: true }),
      })
    },
  }
}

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

/** Receiver writes over the requests store, via the shared row mapping and within its budgets. */
export function createRequestStoreWrites(store: Requests, now: () => number): RequestStoreWrites {
  return {
    findById: async (requestId: string) => (await store.get(requestId)) ?? null,
    addIncomingRequest: (input: IncomingRequestInput) =>
      store.addIncoming(incomingRequestToRow(input, now())),
    decline: (requestId) => store.decline(requestId),
    // Dated by its send time, never ahead of this device's clock.
    claimPaidAnotherWay: (requestId, method, sentAt) =>
      store.claimPaidAnotherWay(requestId, method, Math.min(sentAt ?? now(), now())),
    setDepositAddress: (requestId, sipaAddress) => store.setDepositAddress(requestId, sipaAddress),
  }
}
