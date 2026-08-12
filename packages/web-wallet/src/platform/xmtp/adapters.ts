/**
 * Web implementations of the front-core receiver ports (stage-3 inbox): transfer verification over
 * the asset layer's TokenService + browser PXE, sender-tag resolution over the Registry binder
 * (always a fresh manifest — the contact cache never vouches for a sender), and store writes over
 * the web singletons (TransactionStorage, RequestStorage, ContactStorage).
 */

import { TxHash } from "@aztec/stdlib/tx"
import type { ObsidionWallet, TokenService } from "@obsidion/sdk"
import {
  RequestStorage,
  TagValidationError,
  createTokenTransferVerifier,
  type Contact,
  type ContactsByL2,
  type IStorageAdapter,
  type ITagForwardResolver,
  type ITokenTransferVerifier,
  type IncomingRequestInput,
  type PaymentRequest,
  type PendingHintNodeLike,
  type PendingHintTxReceiptLike,
  type RegistryTagResolution,
  type RequestStoreWrites,
  type RequestTagBindingResolver,
  type RequestTerminalStatus,
  type StoredRequestView,
  type TransactionStorage,
  type TransactionStoreWrites,
  type TransferEventClaimsEnvelope,
  type VerifiedTransferEvent,
  type VerifiedTransferReads,
} from "@obsidion/front-core"
import { resolveTagForCommit, verifyTag } from "../../features/contacts/registryResolution"
import { requestsWriteLock } from "../storage/contactsLock"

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
 * Sender-tag forward resolution: always the Registry with a fresh manifest, never the contact
 * cache. Narrows the rich union to the receiver's contract — `resolved` → `{ l2Address }`,
 * notFound / staleRollup / invalid tag → null (permanent reject), transport throw rethrown so the
 * receiver defers and retries.
 */
export function createTagForwardResolver(
  resolveTag: (tag: string) => Promise<RegistryTagResolution> = resolveTagForCommit,
): ITagForwardResolver {
  return {
    async resolveL2(tag: string): Promise<{ l2Address: string } | null> {
      let resolution: RegistryTagResolution
      try {
        resolution = await resolveTag(tag)
      } catch (cause) {
        if (cause instanceof TagValidationError) return null
        throw cause
      }
      return resolution.status === "resolved" ? { l2Address: resolution.l2Address } : null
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
 * Verified-receive lookup for the request receiver's fulfilment gate: a
 * `request-fulfilled` signal only flips a row once the cited tx exists as a
 * verified `action:"receive"` row matching the request.
 */
export function createVerifiedTransferReads(
  store: Pick<TransactionStorage, "findByTxHash">,
): VerifiedTransferReads {
  return {
    async findVerifiedReceive(txHash: string) {
      const tx = await store.findByTxHash(txHash)
      if (!tx || tx.action !== "receive") return null
      return {
        tokenAddress: tx.token.address,
        decimals: tx.token.decimals,
        amount: tx.token.amount,
      }
    },
  }
}

/** Receiver writes over the web `TransactionStorage` singleton (idempotent by txHash in-store). */
export function createTransactionStoreWrites(
  store: Pick<TransactionStorage, "findByTxHash" | "addIncomingTokenTransaction">,
): TransactionStoreWrites {
  return {
    findByTxHash: (txHash) => store.findByTxHash(txHash),
    addIncomingTokenTransaction: (input) => store.addIncomingTokenTransaction(input),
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

/** Receiver writes over the front-core `RequestStorage`; same row mapping as mobile's adapter. */
export function createRequestStoreWrites(store: RequestStorage): RequestStoreWrites {
  return {
    async findById(requestId: string): Promise<StoredRequestView | null> {
      const row = await store.findById(requestId)
      return row
        ? {
            contactTag: row.contactTag,
            direction: row.direction,
            amount: row.amount,
            amountAtomic: row.amountAtomic,
            tokenDecimals: row.tokenDecimals,
            tokenAddress: row.tokenAddress,
          }
        : null
    },

    recordFulfillmentClaim: (requestId: string, txHash: string) =>
      store.recordFulfillmentClaim(requestId, txHash),
    async addIncomingRequest(input: IncomingRequestInput): Promise<{ inserted: boolean }> {
      const amount = Number(input.amountAtomic) / 10 ** input.decimals
      const request: PaymentRequest = {
        id: input.requestId,
        contactTag: input.requesterTag,
        amount: Number.isFinite(amount) ? amount : 0,
        asset: input.tokenSymbol ?? "BOLD",
        direction: "incoming",
        status: "pending",
        createdAt: Date.now(),
        kind: "contact",
        tokenAddress: input.tokenAddress,
        amountAtomic: input.amountAtomic,
        tokenDecimals: input.decimals,
        note: input.note,
        expiresAt: input.expiresAt,
        networkId: input.networkId,
      }
      return store.addIfAbsent(request)
    },
    applyStatus: (requestId, status: RequestTerminalStatus, txHash?: string) =>
      store.applyStatus(requestId, status, txHash),
  }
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

// Shared web RequestStorage instance — receiver writes and the request UI (U12/U13) must observe
// the same change listeners.
let requestStorage: RequestStorage | null = null

export function getRequestStorage(storage: IStorageAdapter): RequestStorage {
  return (requestStorage ??= new RequestStorage(storage, requestsWriteLock))
}
