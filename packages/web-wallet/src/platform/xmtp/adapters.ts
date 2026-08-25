/**
 * Web implementations of the front-core receiver ports (stage-3 inbox): transfer verification over
 * the asset layer's TokenService + browser PXE, sender-tag resolution over the Registry binder
 * (always a fresh manifest — the contact cache never vouches for a sender), and store writes over
 * the web singletons (TransactionStorage, RequestStorage, ContactStorage).
 */

import { TxHash } from "@aztec/stdlib/tx"
import type { ObsidionWallet, TokenService } from "@obsidion/sdk"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  createTokenTransferVerifier,
  GroupLedgerIngest,
  incomingRequestToRow,
  PotSignatureIngest,
  type Contact,
  type ContactsByL2,
  type GroupLedgerStore,
  type ITokenTransferVerifier,
  type IncomingRequestInput,
  type LinkJoinInput,
  type PendingHintNodeLike,
  type PendingHintTxReceiptLike,
  type PotSignatureStore,
  type RequestStorage,
  type RequestStoreWrites,
  type RequestTagBindingResolver,
  type RequestTerminalStatus,
  type TransferEventClaimsEnvelope,
  type VerifiedTransferEvent,
} from "@obsidion/front-core"
import { verifyTag } from "../../features/contacts/registryResolution"
import { createGroupRosterResolver } from "../../features/group/groupSync"
import type { DraftStorage } from "../../features/paylink/linkRecords"
import {
  createPotRosterResolver,
  createPotSenderBindingResolver,
  createPotSignatureVerifier,
} from "../../features/paylink/potRoster"

/** Live asset-layer services, read at verify time — the client can outlive a tokenService swap. */
export interface TransferVerifierServices {
  tokenService: TokenService | null | undefined
  wallet: ObsidionWallet | undefined
}

/**
 * `ITokenTransferVerifier` over the shared `createTokenTransferVerifier` factory, reading the live
 * asset-layer services per verify. While the asset layer is not connected yet, every verify returns
 * the transient `threw` outcome so the driver retries.
 */
export function createTransferVerifier(
  services: () => TransferVerifierServices,
): ITokenTransferVerifier {
  return {
    async verify(
      claims: TransferEventClaimsEnvelope,
    ): Promise<
      | { ok: true; event: VerifiedTransferEvent }
      | { ok: false; reason: "rejected" | "threw"; cause?: unknown }
    > {
      const { tokenService, wallet } = services()
      if (!tokenService || !wallet) {
        return { ok: false, reason: "threw", cause: new Error("asset layer not ready") }
      }
      return createTokenTransferVerifier({
        tokenService,
        wallet,
        onRegistrationWarn: (err) =>
          console.warn(
            "[webTransferVerifier] sender registration failed; verify may not surface the event",
            err,
          ),
      }).verify(claims)
    },
  }
}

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
    recordFulfillmentClaim: (requestId: string, txHash: string) =>
      store.recordFulfillmentClaim(requestId, txHash),
    addIncomingRequest: (input: IncomingRequestInput) =>
      store.addIfAbsent(incomingRequestToRow(input)),
    applyStatus: (
      requestId,
      status: RequestTerminalStatus,
      txHash?: string,
      patch?: { signingPubkey?: string; joinerL2Address?: string },
    ) => store.applyStatus(requestId, status, txHash, patch),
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

/**
 * Verified group-ledger ingestion over the local group index and the Registry. The roster is what
 * this browser has been told the group is; an entry from anyone outside it, or one whose signature
 * does not check out against the roster's key, is dropped on its own.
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
  )
}

/** Receipt probe over the wallet's Aztec node; throws while the wallet is absent so the receiver defers. */
export function createNodeAdapter(
  getWallet: () => ObsidionWallet | undefined,
): PendingHintNodeLike {
  return {
    async getTxReceipt(txHash: string): Promise<PendingHintTxReceiptLike> {
      const wallet = getWallet()
      if (!wallet) throw new Error("wallet not ready")
      const receipt = await wallet.node.getTxReceipt(TxHash.fromString(txHash))
      return {
        status: receipt.status as PendingHintTxReceiptLike["status"],
        blockNumber: receipt.blockNumber,
      }
    },
  }
}
