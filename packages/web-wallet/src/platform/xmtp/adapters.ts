/**
 * Web implementations of the front-core receiver ports (stage-3 inbox): sender-tag resolution over
 * the Registry binder (always a fresh manifest — the contact cache never vouches for a sender) and
 * store writes over the web singletons (RequestStorage, ContactStorage). Transfer receive is
 * chain-native (`TransferScannerMount`), not an XMTP port.
 */

import {
  incomingRequestToRow,
  type Contact,
  type ContactsByL2,
  type IncomingRequestInput,
  type RequestStorage,
  type RequestStoreWrites,
  type RequestTagBindingResolver,
  type RequestTerminalStatus,
} from "@obsidion/front-core"
import { verifyTag } from "../../features/contacts/registryResolution"

/**
 * Contact lookup + auto-add for transfer attribution. `registerL2` mirrors mobile: a first-time
 * verified sender (tag registry-resolved and proven against the on-chain event) is added to the
 * contact book via the idempotent `addOrMergeContact` — an existing colliding row wins unchanged.
 */
export function createContactsByL2(contacts: {
  getEntries(): Promise<Contact[]>
  addOrMergeContact(entry: Contact): Promise<Contact>
}): ContactsByL2 {
  return {
    async findByL2Address(addr: string): Promise<{ tag: string } | null> {
      try {
        const needle = addr.toLowerCase()
        const match = (await contacts.getEntries()).find(
          (e) =>
            e.tag &&
            (e.addressKind ?? "aztec-l2") === "aztec-l2" &&
            e.address.toLowerCase() === needle,
        )
        return match?.tag ? { tag: match.tag } : null
      } catch {
        return null
      }
    },
    async registerL2({ tag, l2Address }: { tag: string; l2Address: string }): Promise<void> {
      await contacts.addOrMergeContact({
        name: tag,
        address: l2Address,
        addressKind: "aztec-l2",
        tag,
        verified: true,
      })
    },
  }
}

/**
 * Sender-binding lookup for the request receiver: the Registry's published XMTP binding for a tag,
 * always over a fresh manifest. Tag not resolvable / no binding → null (skip); transport throw
 * propagates so the receiver defers.
 */
export function createRequestBindingResolver(
  verify: (tag: string) => Promise<{ xmtpAddress?: string } | null> = verifyTag,
): RequestTagBindingResolver {
  return {
    async resolveXmtpBinding(tag: string): Promise<string | null> {
      const record = await verify(tag)
      return record?.xmtpAddress ?? null
    },
  }
}

/** Receiver writes over the front-core `RequestStorage`, via the shared row mapping. */
export function createRequestStoreWrites(store: RequestStorage): RequestStoreWrites {
  return {
    findById: (requestId: string) => store.findById(requestId),
    addIncomingRequest: (input: IncomingRequestInput) =>
      store.addIfAbsent(incomingRequestToRow(input)),
    applyStatus: (requestId, status: RequestTerminalStatus, txHash?: string) =>
      store.applyStatus(requestId, status, txHash),
  }
}
