/**
 * Mounts front-core's inbox pipeline (driver + connect-back/request receivers) and the
 * chain-native transfer scanner over node adapters — the bot-side mirror of web's mounts.
 * Deep dist imports throughout: front-core's root barrel pulls React via `./hooks`, which a
 * Node CLI must not load.
 */

import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { createPublicClient, http, type PublicClient } from "viem"
import { XmtpInboxReceiverDriver } from "@obsidion/front-core/dist/xmtp/inboxDriver.js"
import { ConnectBackReceiver } from "@obsidion/front-core/dist/xmtp/ConnectBackReceiver.js"
import { RequestReceiver } from "@obsidion/front-core/dist/xmtp/RequestReceiver.js"
import type {
  ITagForwardResolver,
  NewIncomingTokenTx,
  TransactionStoreWrites,
} from "@obsidion/front-core/dist/xmtp/receiverTypes.js"
import { TransferEventScanner } from "@obsidion/front-core/dist/core/services/transactions/TransferEventScanner.js"
import { createTransferEventSource } from "@obsidion/sdk"
import type {
  IncomingRequestInput,
  RequestStoreWrites,
} from "@obsidion/front-core/dist/xmtp/requestReceiverTypes.js"
import { ContactStorage } from "@obsidion/front-core/dist/core/storages/ContactStorage.js"
import { createActivity, type Activity } from "@obsidion/front-core/dist/engine/activity.js"
import { globalEventEmitter } from "@obsidion/front-core/dist/core/services/GlobalEventEmitter.js"
import { getActiveNetworkId } from "@obsidion/front-core/dist/core/activeNetworkId.js"
import {
  createRequests,
  watchPayerApprovals,
  type RequestStatus,
  type Requests,
} from "@obsidion/front-core/dist/engine/requests.js"
import { derived } from "@obsidion/front-core/dist/engine/store.js"
import type { KvStore } from "@obsidion/front-core/dist/engine/kv.js"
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
  /** A request reads paid or declined, where it did not before. */
  onRequestStatus?(requestId: string, status: RequestStatus, txHash?: string): void
}

export interface InboxPipeline {
  driver: XmtpInboxReceiverDriver
  scanner: TransferEventScanner
  contacts: ContactStorage
  transactions: Activity
  requests: Requests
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
      portal: config.oxidePointer.portal,
      expectedGitSha: config.oxidePointer.expectedGitSha,
      network: config.network as Network,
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

/** The scan's activity writes; `onStored` hears each transfer once its row is saved. */
function scanWrites(
  activity: Activity,
  onStored: (input: NewIncomingTokenTx) => void,
): TransactionStoreWrites {
  const waiting = new Map<string, NewIncomingTokenTx>()
  activity.rows.subscribe(() => {
    for (const [hash, input] of waiting) {
      if (!activity.hasTxHash(hash)) continue
      waiting.delete(hash)
      onStored(input)
    }
  })
  return {
    hasTxHash: (txHash) => activity.hasTxHash(txHash),
    upsertScanned(input) {
      // Before the write: one that lands at once is heard as it lands.
      waiting.set(input.txHash.toLowerCase(), input)
      return activity.upsertScanned(input)
    },
  }
}

/** The bot's requests, each paid from its activity rows: the bot tracks no SIPA deposits. */
export function botRequests(kv: KvStore, activity: Activity): Requests {
  return createRequests({
    kv,
    payments: derived([activity.rows], (rows) => ({ rows, deposits: [] })),
  })
}

/** Calls `onStatus` for each request that comes to read paid or declined, once saved. */
export function watchRequestStatus(
  requests: Requests,
  onStatus: NonNullable<PipelineHooks["onRequestStatus"]>,
): () => void {
  const statusOf = () => new Map(requests.view.get().map((r) => [r.id, r.status]))
  let seen = statusOf()
  return requests.view.subscribe(() => {
    for (const request of requests.view.get()) {
      const { id, status } = request
      if (status !== seen.get(id) && (status === "fulfilled" || status === "declined")) {
        onStatus(id, status, request.fulfillmentTxHash)
      }
    }
    seen = statusOf()
  })
}

export interface BuildPipelineOptions {
  wallet: AztecWallet
  xmtp: NodeXmtpClient
  storage: FileStorageAdapter
  config: ResolvedConfig
  /** The bot's local tag label (unregistered unless the tag was claimed on the Registry). */
  tag: string
  hooks?: PipelineHooks
}

export function buildInboxPipeline(opts: BuildPipelineOptions): InboxPipeline {
  const { wallet, xmtp, storage, config, hooks } = opts
  const resolveTag = makeResolveTag(config)

  const contacts = ContactStorage.get(storage)
  const transactions = createActivity({
    kv: storage.kv,
    networkId: getActiveNetworkId,
    onIncoming: (tx) => globalEventEmitter.emitIncomingTransfer(tx),
  })
  const requests = botRequests(storage.kv, transactions)
  watchPayerApprovals({
    requests: requests.view,
    rows: transactions.rows,
    contacts: contacts.rows,
    approve: (address) => contacts.approveAutoAdded(address),
  })
  if (hooks?.onRequestStatus) watchRequestStatus(requests, hooks.onRequestStatus)
  const issuedConnects = IssuedConnectStorage.get(storage)

  const connectBackReceiver = new ConnectBackReceiver(
    issuedConnects,
    { addOrMergeContact: (entry) => contacts.addOrMergeContact(entry) },
    createClaimedTagVerifier(resolveTag),
    receiverLogger,
  )

  // Chain-native transfer ingest: scan the bot's own private Transfer events; the sender's
  // tag rides the event meta and is verified against the on-chain `from` via the registry.
  const scanner = new TransferEventScanner({
    source: createTransferEventSource({
      wallet: wallet.backend,
      tokenAddress: wallet.defaultTokenAddress,
      accountAddress: wallet.l2Address,
    }),
    kv: storage.kv,
    transactionStore: scanWrites(transactions, (input) => hooks?.onTransferStored?.(input)),
    tags: tagForwardResolver(resolveTag),
    contacts: {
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
    token: {
      address: wallet.defaultTokenAddress,
      symbol: wallet.tokenSymbol,
      decimals: wallet.tokenDecimals,
    },
  })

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
    decline: (requestId) => requests.decline(requestId),
  }

  const driver = XmtpInboxReceiverDriver.getOrCreate({
    xmtp,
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

  return {
    driver,
    scanner,
    contacts,
    transactions,
    requests,
    issuedConnects,
    resolveTag,
  }
}
