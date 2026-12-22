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

type ContactReads = { all(): Promise<readonly Contact[]> }

export function createContactsByL2(
  contacts: ContactReads & Pick<Contacts, "mergeContact" | "approveContact">,
): ContactsByL2 {
  const normalizeName = (name: string) => name.trim().replace(/\s+/g, "").toLowerCase()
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
    async registerL2({ tag, l2Address }: { tag: string; l2Address: string }): Promise<void> {
      const tagNeedle = tag.toLowerCase()
      const nameNeedle = normalizeName(tag)
      const entries = await bestEffort("unknown", contacts.all())
      if (!entries) return
      const collidesWithPending = entries.some(
        (e) =>
          (e.addressKind as string | undefined) === "pending-handshake" &&
          ((e.tag ?? "").toLowerCase() === tagNeedle || normalizeName(e.name ?? "") === nameNeedle),
      )
      if (collidesWithPending) return

      await contacts.mergeContact({
        name: tag,
        address: l2Address,
        addressKind: "aztec-l2",
        tag,
        verified: true,
      })
    },
    async approveL2(l2Address: string): Promise<void> {
      await contacts.approveContact(l2Address)
    },
  }
}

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

export function createRequestStoreWrites(store: Requests, now: () => number): RequestStoreWrites {
  return {
    findById: async (requestId: string) => (await store.get(requestId)) ?? null,
    addIncomingRequest: (input: IncomingRequestInput) =>
      store.addIncoming(incomingRequestToRow(input, now())),
    decline: (requestId) => store.decline(requestId),
    claimPaidAnotherWay: (requestId, method, sentAt) =>
      store.claimPaidAnotherWay(requestId, method, Math.min(sentAt ?? now(), now())),
    setDepositAddress: (requestId, sipaAddress) => store.setDepositAddress(requestId, sipaAddress),
  }
}
