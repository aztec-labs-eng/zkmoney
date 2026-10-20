/**
 * Web implementations of the front-core receiver ports (stage-3 inbox): sender-tag resolution over
 * the Registry (always a fresh manifest — the contact cache never vouches for a sender) and
 * store writes over the web singletons (RequestStorage, ContactStorage). Transfer receive is
 * chain-native (`TransferScannerMount`), not an XMTP port.
 */

import type { ObsidionWallet } from "@obsidion/sdk"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  GroupLedgerIngest,
  approvedContactTags,
  contactRowFromEntry,
  incomingRequestToRow,
  PotJoinIngest,
  PotSavingsIngest,
  PotSignatureIngest,
  isPaymentContactEntry,
  parsePotLinkRequestId,
  type Contact,
  type ContactsByL2,
  type GroupLedgerStore,
  type IncomingRequestInput,
  type LinkJoinInput,
  type OwnInboxResolver,
  type PotJoinStore,
  type PotSignatureStore,
  type PotTicketStore,
  type PotTicketVerifier,
  type RequestSenderPolicy,
  type RequestStorage,
  type RequestStoreWrites,
  type RequestTagBindingResolver,
  type RequestTerminalStatus,
} from "@obsidion/front-core"
import { verifyTag } from "../../features/contacts/registryResolution"
import { attachOwnPot, createGroupPotPayoutResolver } from "../../features/group/groupPot"
import { createGroupRosterResolver, rememberOwnGroupMessage } from "../../features/group/groupSync"
import { loadWalletIdentity, type WalletIdentity } from "../../features/identity/walletIdentity"
import type { DraftStorage } from "../../features/paylink/linkRecords"
import { potDraftStartedAt } from "../../features/paylink/potDraft"
import {
  createPotJoinVerifier,
  createPotRosterResolver,
  createPotSenderBindingResolver,
  createPotSignatureVerifier,
} from "../../features/paylink/potRoster"
import { accountLocalStorage } from "../storage/accountLocalStorage"
import { replayParkedRequests } from "./xmtpLifecycle"

/**
 * Contact lookup + auto-add for transfer attribution. `registerL2`: a first-time
 * verified sender (tag registry-resolved and proven against the on-chain event) is added to the
 * contact book via the idempotent `addOrMergeContact` — an existing colliding row wins unchanged,
 * EXCEPT a `pending-handshake` row, which that method replaces outright. This path skips those, so
 * an unsolicited transfer can never finish a handshake the user is still waiting on. The row is
 * `autoAdded`: a transfer does not make the sender a contact who may send requests.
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
      // A stranger who claims a tag the user is mid-handshake with could otherwise take over that
      // contact by sending dust: the merge REPLACES a pending row on a tag/name collision.
      const needle = tag.toLowerCase()
      const entries = await contacts.getEntries().catch(() => [] as Contact[])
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
        autoAdded: true,
      })
    },
  }
}

/**
 * Sender lookup for the request receiver: a tag's Registry bootstrap address, always over a fresh
 * manifest. Tag not resolvable → null (skip); transport throw propagates so the receiver defers.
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

/** With the Settings toggle off, only contacts the user added may send requests. */
export function createRequestSenderPolicy(
  contacts: { getEntries(): Promise<Contact[]> },
  allowNonContacts: () => boolean,
): RequestSenderPolicy {
  return {
    async admitsRequester(tag: string): Promise<boolean> {
      if (allowNonContacts()) return true
      const rows = (await contacts.getEntries())
        .filter(isPaymentContactEntry)
        .map(contactRowFromEntry)
      return approvedContactTags(rows).has(tag.toLowerCase())
    },
  }
}

/** This account's inbox and identity, so what it sent from another device is told apart. */
export function createOwnInboxResolver(
  client: { readonly inboxId: string | null },
  identity: () => WalletIdentity | null = loadWalletIdentity,
): OwnInboxResolver {
  return {
    async resolveOwnInbox() {
      const inboxId = client.inboxId
      const me = identity()
      if (!inboxId || !me?.handle) return null
      return { inboxId, tag: me.handle, l2Address: me.address }
    },
  }
}

/**
 * Receiver writes over the front-core `RequestStorage`, via the shared row mapping. This wallet's
 * own group invites, roster announcements and pot shares from another device rebuild the group or
 * the pot here; what they unblock is re-run from the parked messages.
 */
export function createRequestStoreWrites(
  store: RequestStorage,
  groupIndex: DraftStorage = accountLocalStorage,
  replay: () => Promise<number> = replayParkedRequests,
): RequestStoreWrites {
  return {
    recordOwnRequest: async (input: IncomingRequestInput) => {
      const draftId = parsePotLinkRequestId(input.requestId)
      const result =
        input.potKind === "group"
          ? await rememberOwnGroupMessage(groupIndex, store, input)
          : input.link && draftId
          ? attachOwnPot(input.link, groupIndex, potDraftStartedAt(draftId))
          : null
      if (result?.inserted) void replay()
      return result
    },
    findById: (requestId: string) => store.findById(requestId),
    addIncomingRequest: (input: IncomingRequestInput) =>
      store.addIfAbsent(incomingRequestToRow(input)),
    applyStatus: (
      requestId,
      status: RequestTerminalStatus,
      txHash?: string,
      patch?: { signingPubkey?: string; joinerL2Address?: string },
    ) => store.applyStatus(requestId, status, txHash, patch),
    replaceGroupLink: (requestId, requesterTag, link) =>
      store.replaceGroupLink(requestId, requesterTag, link),
    // An invite-link joiner: the creator's draft lists this row like a contact invite that has
    // already been accepted.
    addLinkJoin: (input: LinkJoinInput) =>
      store.addIfAbsent({
        id: input.requestId,
        contactTag: input.joinerTag,
        amount: 0,
        asset: WALLET_TOKEN_SYMBOL,
        direction: "outgoing",
        status: "accepted",
        createdAt: Date.now(),
        kind: "contact",
        amountAtomic: "0",
        invite: "split-pot",
        networkId: input.networkId,
        signingPubkey: input.signingPubkey,
        joinerL2Address: input.joinerL2Address,
        potKind: input.potKind,
      }),
  }
}

/** Verified `pot-signature` ingestion over the local link index, the live node, and the Registry. */
export function createPotSignatureIngest(
  store: PotSignatureStore,
  linkIndex: DraftStorage,
  getWallet: () => ObsidionWallet | undefined,
  logger?: { warn(message: string, context?: Record<string, unknown>): void },
): PotSignatureIngest {
  return new PotSignatureIngest(
    store,
    createPotRosterResolver(linkIndex),
    createPotSignatureVerifier(getWallet),
    createPotSenderBindingResolver(),
    logger,
  )
}

/** Payout tickets checked against the slot's pot key and the profile's Sky deployment, loaded on use. */
function createLazyPotTicketVerifier(
  getWallet: () => ObsidionWallet | undefined,
): PotTicketVerifier {
  return {
    verify: async (input) =>
      (await import("../../features/paylink/potSavingsSync"))
        .createPotTicketVerifier(getWallet)
        .verify(input),
  }
}

/** Verified `pot-join` ingestion over the local link index, the live node, and the Registry. */
export function createPotJoinIngest(
  store: PotJoinStore,
  linkIndex: DraftStorage,
  getWallet: () => ObsidionWallet | undefined,
  logger?: { warn(message: string, context?: Record<string, unknown>): void },
): PotJoinIngest {
  const tickets = createLazyPotTicketVerifier(getWallet)
  return new PotJoinIngest(
    store,
    createPotRosterResolver(linkIndex),
    { ...createPotJoinVerifier(getWallet), verifyTicket: (input) => tickets.verify(input) },
    createPotSenderBindingResolver(),
    logger,
  )
}

/**
 * Verified payout tickets for pots that save, over the local link index and the Registry, and the
 * payments pots make to this account by its tag.
 */
export function createPotSavingsIngest(
  store: PotTicketStore,
  linkIndex: DraftStorage,
  getWallet: () => ObsidionWallet | undefined,
  logger?: { warn(message: string, context?: Record<string, unknown>): void },
): PotSavingsIngest {
  return new PotSavingsIngest(
    store,
    createPotRosterResolver(linkIndex),
    createLazyPotTicketVerifier(getWallet),
    createPotSenderBindingResolver(),
    {
      paid: async (content) =>
        (await import("../../features/paylink/potSavingsSync")).recordPotPaid(content),
    },
    logger,
  )
}

/**
 * Verified group-ledger ingestion over the local group index and the Registry. The roster is what
 * this browser has been told the group is; an entry from anyone outside it, or one whose signature
 * does not check out against the roster's key, is dropped on its own. An edge a pot payout settled
 * is checked against the group's approved pot payouts.
 */
export function createGroupLedgerIngest(
  store: GroupLedgerStore,
  groupIndex: DraftStorage,
  logger?: { warn(message: string, context?: Record<string, unknown>): void },
): GroupLedgerIngest {
  return new GroupLedgerIngest(
    store,
    createGroupRosterResolver(groupIndex),
    createPotSenderBindingResolver(),
    logger,
    undefined,
    createGroupPotPayoutResolver(),
  )
}
