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
import type { ITagForwardResolver } from "@obsidion/front-core/dist/xmtp/receiverTypes.js"
import type { Transaction } from "@obsidion/front-core/dist/types/transactions.js"
import { TransferEventScanner } from "@obsidion/front-core/dist/core/services/transactions/TransferEventScanner.js"
import { createTransferEventSource } from "@obsidion/sdk"
import type {
  IncomingRequestInput,
  RequestStoreWrites,
} from "@obsidion/front-core/dist/xmtp/requestReceiverTypes.js"
import { ContactStorage } from "@obsidion/front-core/dist/core/storages/ContactStorage.js"
import { createActivity, type Activity } from "@obsidion/front-core/dist/engine/activity.js"
import { getActiveNetworkId } from "@obsidion/front-core/dist/core/activeNetworkId.js"
import {
  createRequests,
  watchPayerApprovals,
  type RequestStatus,
  type Requests,
} from "@obsidion/front-core/dist/engine/requests.js"
import { derived, type ReadonlyStore } from "@obsidion/front-core/dist/engine/store.js"
import type { RecordSet } from "@obsidion/front-core/dist/engine/persistentStore.js"
import type { Database } from "@obsidion/front-core/dist/engine/database.js"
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
  /** A verified transfer's row was saved (spendable once PXE synced). */
  onTransferStored?(row: Transaction): void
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

/** The bot's requests, each paid from its activity rows: the bot tracks no SIPA deposits. */
export function botRequests(
  db: Database,
  activity: Activity,
): { requests: Requests; paying: ReadonlyStore<RecordSet<Transaction>> } {
  const paying = activity.query("request", {})
  const requests = createRequests({
    db,
    payments: derived([paying], (rows) => ({ ...rows, rows: rows.records, deposits: [] })),
  })
  return { requests, paying }
}

/** Calls `onStatus` for each request that comes to read paid or declined, once saved. */
export function watchRequestStatus(
  { requests, paying }: ReturnType<typeof botRequests>,
  onStatus: NonNullable<PipelineHooks["onRequestStatus"]>,
): () => void {
  const statusOf = () => new Map(requests.view.get().map((r) => [r.id, r.status]))
  /** Unset until the requests and their payments are read: what they show then is no change. */
  let seen: Map<string, string> | undefined
  const check = () => {
    if (!paying.get().loaded || !requests.loaded.get()) return
    if (seen) {
      for (const request of requests.view.get()) {
        const { id, status } = request
        if (status !== seen.get(id) && (status === "fulfilled" || status === "declined")) {
          onStatus(id, status, request.fulfillmentTxHash)
        }
      }
    }
    seen = statusOf()
  }
  const offs = [
    requests.view.subscribe(check),
    requests.loaded.subscribe(check),
    paying.subscribe(check),
  ]
  check()
  return () => offs.forEach((off) => off())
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
  const transactions = createActivity({ db: storage.db, networkId: getActiveNetworkId })
  const bot = botRequests(storage.db, transactions)
  const { requests } = bot
  watchPayerApprovals({
    requests,
    rows: derived([bot.paying], (rows) => rows.records),
    approve: (address) => contacts.approveAutoAdded(address),
  })
  if (hooks?.onRequestStatus) watchRequestStatus(bot, hooks.onRequestStatus)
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
    db: storage.db,
    transactionStore: transactions,
    onFiled: (rows) => {
      for (const row of rows) {
        if (row.action === "send" || row.action === "receive") hooks?.onTransferStored?.(row)
      }
    },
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
