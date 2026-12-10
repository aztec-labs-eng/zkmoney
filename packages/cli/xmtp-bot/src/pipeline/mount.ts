/**
 * Mounts front-core's inbox pipeline (driver + request receiver) and the
 * chain-native transfer scanner over node adapters — the bot-side mirror of web's mounts.
 * Imports front-core through `./headless`, the entry that reaches no React and no images.
 */

import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { createPublicClient, http, type PublicClient } from "viem"
import {
  XmtpInboxReceiverDriver,
  RequestReceiver,
  type ITagForwardResolver,
  type Transaction,
  TransferEventScanner,
  type IncomingRequestInput,
  type RequestStoreWrites,
  createContacts,
  type Contacts,
  createTransfers,
  type Transfers,
  createXmtpCursors,
  createRequests,
  payerApprovals,
  type RequestStatus,
  type Requests,
  type Task,
  derived,
  type ReadonlyStore,
  type RecordSet,
  type Database,
  resolveTagViaRegistry,
  WalletError,
  type RegistryTagResolution,
  tagVouched,
} from "@obsidion/front-core/headless"
import { createTransferEventSource } from "@obsidion/sdk"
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
  contacts: Contacts
  transactions: Transfers
  requests: Requests
  /** Makes the payer of each paid request a full contact; the bot's runtime runs it. */
  payerApprovals: Task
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
        if (cause instanceof WalletError && cause.code === "name.invalid") return null
        throw cause
      }
      return resolution.status === "resolved" ? { l2Address: resolution.l2Address } : null
    },
  }
}

/** The bot's requests, each paid from its activity rows: the bot tracks no SIPA deposits. */
export function botRequests(
  db: Database,
  transfers: Transfers,
): { requests: Requests; paying: ReadonlyStore<RecordSet<Transaction>> } {
  const paying = transfers.where("request", {})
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

  const contacts = createContacts({ db: storage.db, now: Date.now })
  const transactions = createTransfers({ db: storage.db, now: Date.now })
  const bot = botRequests(storage.db, transactions)
  const { requests } = bot
  if (hooks?.onRequestStatus) watchRequestStatus(bot, hooks.onRequestStatus)

  // Chain-native transfer ingest: scan the bot's own private Transfer events; the sender's
  // tag rides the event meta and is verified against the on-chain `from` via the registry.
  const scanner = new TransferEventScanner({
    now: Date.now,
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
          const match = (await contacts.all()).find(
            (e) =>
              e.tag &&
              (e.addressKind ?? "aztec-l2") === "aztec-l2" &&
              e.address.toLowerCase() === needle &&
              tagVouched(e),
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
        ...(input.sentAt !== undefined && input.sentAt > 0 && { sentAt: input.sentAt }),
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
    cancel: (requestId) => requests.markCancelReceived(requestId),
    remind: (requestId, requesterTag, sentAt) =>
      requests.markReminderReceived(requestId, { from: requesterTag, sentAt, now: Date.now() }),
    claimPaidAnotherWay: (requestId, method, sentAt) =>
      requests.claimPaidAnotherWay(requestId, method, Math.min(sentAt ?? Date.now(), Date.now())),
    setDepositAddress: (requestId, sipaAddress) =>
      requests.setDepositAddress(requestId, sipaAddress),
  }

  const driver = new XmtpInboxReceiverDriver({
    xmtp,
    requestReceiver: new RequestReceiver(requestStoreWrites, receiverLogger),
    currentAccount: async () => ({
      tag: opts.tag,
      l2Address: wallet.l2Address,
      rollupId: config.network,
    }),
    cursors: createXmtpCursors({ db: storage.db }),
  })

  return {
    driver,
    scanner,
    contacts,
    transactions,
    requests,
    payerApprovals: payerApprovals({
      requests,
      rows: derived([bot.paying], (rows) => rows.records),
      approve: (address) => contacts.approveAutoAdded(address),
    }),
    resolveTag,
  }
}
