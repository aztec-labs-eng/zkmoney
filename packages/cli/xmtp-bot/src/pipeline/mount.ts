/**
 * Mounts front-core's inbox pipeline (driver + transfer/connect-back/request
 * receivers) over node adapters — the bot-side mirror of web's XmtpMount.
 * Deep dist imports throughout: front-core's root barrel pulls React via
 * `./hooks`, which a Node CLI must not load.
 */

import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { TxHash } from "@aztec/stdlib/tx"
import { createPublicClient, http, type PublicClient } from "viem"
import { XmtpInboxReceiverDriver } from "@obsidion/front-core/dist/xmtp/inboxDriver.js"
import { TransferReceiver } from "@obsidion/front-core/dist/xmtp/TransferReceiver.js"
import { ConnectBackReceiver } from "@obsidion/front-core/dist/xmtp/ConnectBackReceiver.js"
import { RequestReceiver } from "@obsidion/front-core/dist/xmtp/RequestReceiver.js"
import { startRequestFulfillmentReconciler } from "@obsidion/front-core/dist/xmtp/requestFulfillmentReconciler.js"
import type {
  ITagForwardResolver,
  ITokenTransferVerifier,
  NewIncomingTokenTx,
  TransferEventClaimsEnvelope,
} from "@obsidion/front-core/dist/xmtp/receiverTypes.js"
import type { TxReceiptLike } from "@obsidion/front-core/dist/core/services/transactions/nodeLike.js"
import type {
  IncomingRequestInput,
  RequestStoreWrites,
  RequestTerminalStatus,
} from "@obsidion/front-core/dist/xmtp/requestReceiverTypes.js"
import { ContactStorage } from "@obsidion/front-core/dist/core/storages/ContactStorage.js"
import { TransactionStorage } from "@obsidion/front-core/dist/core/storages/TransactionStorage.js"
import { RequestStorage } from "@obsidion/front-core/dist/core/storages/RequestStorage.js"
import { IssuedConnectStorage } from "@obsidion/front-core/dist/core/storages/IssuedConnectStorage.js"
import { resolveTagViaRegistry } from "@obsidion/front-core/dist/oxide/registryTagResolution.js"
import {
  TagValidationError,
  type RegistryTagResolution,
} from "@obsidion/front-core/dist/core/services/RegistryTagResolver.js"
import { createClaimedTagVerifier } from "@obsidion/front-core/dist/xmtp/tagForwardResolver.js"
import type { Network } from "@obsidion/sdk"
import type { AztecWallet } from "../aztec.ts"
import type { ResolvedConfig } from "../config.ts"
import type { FileStorageAdapter } from "./fileStorage.ts"
import type { NodeXmtpClient } from "./nodeXmtpClient.ts"
import { log } from "../log.ts"

export interface PipelineHooks {
  /** A verified transfer landed in the tx store (spendable once PXE synced). */
  onTransferStored?(input: NewIncomingTokenTx): void
  /** An incoming payment request was stored (freshly inserted only). */
  onIncomingRequest?(input: IncomingRequestInput): void
  /** A request flipped to a terminal status (fulfilled / declined). */
  onRequestStatus?(requestId: string, status: RequestTerminalStatus, txHash?: string): void
}

export interface InboxPipeline {
  driver: XmtpInboxReceiverDriver
  contacts: ContactStorage
  transactions: TransactionStorage
  requests: RequestStorage
  issuedConnects: IssuedConnectStorage
  resolveTag(tag: string): Promise<RegistryTagResolution>
}

const receiverLogger = {
  warn: (message: string, context?: Record<string, unknown>) =>
    log.raw({ kind: "receiver-warn", message, ...context }),
}

/** Registry forward resolution bound to the bot's L1 + manifest config. */
export function makeResolveTag(
  config: ResolvedConfig,
): (tag: string) => Promise<RegistryTagResolution> {
  const publicClient = createPublicClient({ transport: http(config.l1RpcUrl) }) as PublicClient
  return (tag: string) =>
    resolveTagViaRegistry(tag, {
      publicClient,
      manifestUrl: config.oxidePointer.manifestUrl,
      version: config.oxidePointer.version,
      expectedGitSha: config.oxidePointer.expectedGitSha,
      network: config.network as Network,
      chainId: config.l1ChainId,
    })
}

/** Web's createTagForwardResolver narrowing: resolved → {l2Address}, notFound/invalid → null. */
function tagForwardResolver(
  resolveTag: (tag: string) => Promise<RegistryTagResolution>,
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

/** Register-sender-then-verify over the bot's TokenService + PXE (mirrors web's adapter). */
function transferVerifier(wallet: AztecWallet): ITokenTransferVerifier {
  return {
    async verify(claims: TransferEventClaimsEnvelope) {
      try {
        const sender = AztecAddress.fromStringUnsafe(claims.sender)
        try {
          const pxe = wallet.backend.pxe as unknown as {
            registerTaggingSecretSource?: (args: unknown) => Promise<unknown>
            registerSender?: (sender: unknown) => Promise<unknown>
          }
          if (typeof pxe.registerTaggingSecretSource === "function") {
            await pxe.registerTaggingSecretSource({ kind: "address-derived", sender })
          } else {
            await pxe.registerSender?.(sender)
          }
        } catch (err) {
          receiverLogger.warn("sender registration failed; verify may not surface the event", {
            message: err instanceof Error ? err.message : String(err),
          })
        }
        const result = await wallet.tokenService.verifyTransferClaims({
          sender,
          recipient: AztecAddress.fromStringUnsafe(claims.recipient),
          amount: BigInt(claims.amount),
          blockNumber: claims.blockNumber,
          txHash: TxHash.fromString(claims.txHash),
          recipientAccount: wallet.account,
          useRawAmount: true,
        })
        if (!result.ok) {
          if (result.reason === "mismatch")
            return { ok: false as const, reason: "rejected" as const }
          return { ok: false as const, reason: "threw" as const, cause: result.cause }
        }
        return {
          ok: true as const,
          event: {
            from: result.event.from.toString(),
            to: result.event.to.toString(),
            amount: result.event.amount.toString(),
            txHash: claims.txHash,
            blockNumber: result.event.blockNumber,
            requestId: result.event.requestId,
          },
        }
      } catch (cause) {
        return { ok: false as const, reason: "threw" as const, cause }
      }
    },
  }
}

export interface BuildPipelineOptions {
  wallet: AztecWallet
  xmtp: NodeXmtpClient
  storage: FileStorageAdapter
  config: ResolvedConfig
  /** The bot's local tag label (unregistered unless register-sandbox ran). */
  tag: string
  hooks?: PipelineHooks
}

export function buildInboxPipeline(opts: BuildPipelineOptions): InboxPipeline {
  const { wallet, xmtp, storage, config, hooks } = opts
  const resolveTag = makeResolveTag(config)

  const contacts = ContactStorage.get(storage)
  const transactions = TransactionStorage.get(storage)
  const requests = new RequestStorage(storage)
  const issuedConnects = IssuedConnectStorage.get(storage)

  const connectBackReceiver = new ConnectBackReceiver(
    issuedConnects,
    { addOrMergeContact: (entry) => contacts.addOrMergeContact(entry) },
    createClaimedTagVerifier(resolveTag),
    receiverLogger,
  )

  const receiver = new TransferReceiver(
    transferVerifier(wallet),
    tagForwardResolver(resolveTag),
    {
      async findByL2Address(addr: string) {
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
    },
    {
      findByTxHash: (txHash) => transactions.findByTxHash(txHash),
      addIncomingTokenTransaction: async (input) => {
        const row = await transactions.addIncomingTokenTransaction(input)
        hooks?.onTransferStored?.(input)
        return row
      },
    },
    {
      async getTxReceipt(txHash: string): Promise<TxReceiptLike> {
        const receipt = await wallet.backend.node.getTxReceipt(TxHash.fromString(txHash))
        return {
          status: String(receipt.status) as TxReceiptLike["status"],
          blockNumber: receipt.blockNumber === undefined ? undefined : Number(receipt.blockNumber),
        }
      },
    },
    receiverLogger,
  )

  const requestStoreWrites: RequestStoreWrites = {
    async addIncomingRequest(input: IncomingRequestInput): Promise<{ inserted: boolean }> {
      const amount = Number(input.amountAtomic) / 10 ** input.decimals
      const result = await requests.addIfAbsent({
        id: input.requestId,
        contactTag: input.requesterTag,
        amount: Number.isFinite(amount) ? amount : 0,
        asset: input.tokenSymbol ?? WALLET_TOKEN_SYMBOL,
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
      })
      if (result.inserted) hooks?.onIncomingRequest?.(input)
      return result
    },
    applyStatus: async (requestId, status: RequestTerminalStatus, txHash?: string) => {
      const result = await requests.applyStatus(requestId, status, txHash)
      hooks?.onRequestStatus?.(requestId, status, txHash)
      return result
    },
  }

  // Flips the bot's outgoing `send-request` rows when a verified receive carries the id in meta;
  // the startup sweep heals joins missed while the process was down.
  startRequestFulfillmentReconciler(
    {
      list: () => requests.list(),
      applyStatus: (id, status, txHash) =>
        requestStoreWrites.applyStatus(id, status as RequestTerminalStatus, txHash),
    },
    transactions,
  )

  const driver = XmtpInboxReceiverDriver.getOrCreate({
    xmtp,
    receiver,
    connectBackReceiver,
    requestReceiver: new RequestReceiver(requestStoreWrites, receiverLogger),
    ownXmtpAddress: xmtp.xmtpAddress,
    currentAccount: async () => ({
      tag: opts.tag,
      l2Address: wallet.l2Address,
      rollupId: config.network,
    }),
    asyncStorage: storage,
  })

  return { driver, contacts, transactions, requests, issuedConnects, resolveTag }
}
