/**
 * Web implementations of the front-core receiver ports (stage-3 inbox): transfer verification over
 * the asset layer's TokenService + browser PXE, sender-tag resolution over the Registry binder
 * (always a fresh manifest — the contact cache never vouches for a sender), and store writes over
 * the web singletons (TransactionStorage, RequestStorage, ContactStorage).
 */

import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxHash } from "@aztec/stdlib/tx"
import type { ObsidionWallet, TokenService, TokenTransferEventClaims } from "@obsidion/sdk"
import {
  RequestStorage,
  TagValidationError,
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
  type RequestTerminalStatus,
  type TransactionStorage,
  type TransactionStoreWrites,
  type TransferEventClaimsEnvelope,
  type VerifiedTransferEvent,
} from "@obsidion/front-core"
import { resolveTagForCommit } from "../../features/contacts/registryResolution"
import { requestsWriteLock } from "../storage/contactsLock"

/** Live asset-layer services, read at verify time — the client can outlive a tokenService swap. */
export interface TransferVerifierServices {
  tokenService: TokenService | null | undefined
  wallet: ObsidionWallet | undefined
}

/**
 * `ITokenTransferVerifier` over `TokenService.verifyTransferClaims` against the browser PXE.
 * Mirrors mobile's adapter: claims parse into sdk runtime types, the sender is registered with PXE
 * first (else the on-chain TransferEvent never decrypts into the recipient's scope), and the
 * returned event carries the decoded on-chain values, never the wire claims. While the asset layer
 * is not connected yet, every verify returns the transient `threw` outcome so the driver retries.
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

      let sdkClaims: TokenTransferEventClaims
      try {
        sdkClaims = {
          sender: AztecAddress.fromStringUnsafe(claims.sender),
          recipient: AztecAddress.fromStringUnsafe(claims.recipient),
          amount: BigInt(claims.amount),
          blockNumber: claims.blockNumber,
          txHash: TxHash.fromString(claims.txHash),
          useRawAmount: true,
        }
      } catch (cause) {
        // Parse failure on attacker-controlled claim fields: persistent, so the
        // wiring's retry budget burns out quickly.
        return { ok: false, reason: "threw", cause }
      }

      try {
        try {
          const pxe = wallet.pxe as {
            registerTaggingSecretSource?: (args: unknown) => Promise<unknown>
            registerSender?: (sender: unknown) => Promise<unknown>
          }
          if (typeof pxe.registerTaggingSecretSource === "function") {
            await pxe.registerTaggingSecretSource({
              kind: "address-derived",
              sender: sdkClaims.sender,
            })
          } else {
            await pxe.registerSender?.(sdkClaims.sender)
          }
        } catch (err) {
          console.warn(
            "[webTransferVerifier] sender registration failed; verify may not surface the event",
            err,
          )
        }

        const result = await tokenService.verifyTransferClaims(sdkClaims)
        if (!result.ok) {
          // `mismatch` is the cryptographic rejection; `not-yet-available` / `threw`
          // are transient and map onto the receiver's `verifier-threw` defer.
          if (result.reason === "mismatch") return { ok: false, reason: "rejected" }
          return { ok: false, reason: "threw", cause: result.cause }
        }
        return {
          ok: true,
          event: {
            from: result.event.from.toString(),
            to: result.event.to.toString(),
            amount: result.event.amount.toString(),
            txHash: claims.txHash,
            blockNumber: result.event.blockNumber,
          },
        }
      } catch (cause) {
        return { ok: false, reason: "threw", cause }
      }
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
 * Display-only contact lookup for transfer attribution. `registerL2` is deliberately absent on web
 * (security review): a first-time verified sender is never auto-added; the receiver falls back to
 * raw L2-address attribution.
 */
export function createContactsByL2(contacts: { getEntries(): Promise<Contact[]> }): ContactsByL2 {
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

/** Receiver writes over the front-core `RequestStorage`; same row mapping as mobile's adapter. */
export function createRequestStoreWrites(store: RequestStorage): RequestStoreWrites {
  return {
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
