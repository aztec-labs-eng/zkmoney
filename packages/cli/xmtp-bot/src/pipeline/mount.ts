import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { createPublicClient, http, type PublicClient } from "viem"
import {
  XmtpInboxReceiverDriver,
  RequestReceiver,
  createTagForwardResolver,
  type Transaction,
  transferEvents,
  type TransferEvents,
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
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import { createTransferEventSource } from "@obsidion/sdk"
import type { Network } from "@obsidion/sdk"
import type { AztecWallet } from "../aztec.ts"
import type { ResolvedConfig } from "../config.ts"
import type { FileStorageAdapter } from "./fileStorage.ts"
import type { NodeXmtpClient } from "./nodeXmtpClient.ts"
import { log } from "../log.ts"
import { vouchedTagAt } from "../contacts.ts"

export interface PipelineHooks {
  onTransferStored?(row: Transaction): void
  onIncomingRequest?(input: IncomingRequestInput): void
  onRequestStatus?(requestId: string, status: RequestStatus, txHash?: string): void
}

export interface InboxPipeline {
  driver: XmtpInboxReceiverDriver
  scanner: TransferEvents
  contacts: Contacts
  transactions: Transfers
  requests: Requests
  payerApprovals: Task
  resolveTag(tag: string): Promise<RegistryTagResolution>
}

const receiverLogger = {
  warn: (message: string, context?: Record<string, unknown>) =>
    log.raw({ kind: "receiver-warn", message, ...context }),
}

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

export function botRequests(
  db: Database,
  transfers: Transfers,
): { requests: Requests; paying: ReadonlyStore<RecordSet<Transaction>> } {
  const paying = transfers.where("request", {})
  const requests = createRequests({
    db,
    payments: derived([paying], (rows) => ({ ...rows, rows: rows.records, deposits: [] })),
    milestones: { reached: () => false },
  })
  return { requests, paying }
}

export function watchRequestStatus(
  { requests, paying }: ReturnType<typeof botRequests>,
  onStatus: NonNullable<PipelineHooks["onRequestStatus"]>,
): () => void {
  const statusOf = () => new Map(requests.view.get().map((r) => [r.id, r.status]))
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

  const events = transferEvents({
    now: Date.now,
    source: createTransferEventSource({
      wallet: wallet.backend,
      tokenAddress: wallet.defaultTokenAddress,
      accountAddress: wallet.l2Address,
    }),
    db: storage.db,
    transactionStore: transactions,
    tags: createTagForwardResolver(resolveTag),
    contacts: { findByL2Address: (addr: string) => vouchedTagAt(contacts, addr) },
    token: {
      address: wallet.defaultTokenAddress,
      symbol: wallet.tokenSymbol,
      decimals: wallet.tokenDecimals,
    },
  })

  const scanner: TransferEvents = {
    async pass(ctx, pass) {
      await wallet.backend.advance()
      const result = await events.pass(ctx, pass)
      for (const row of result.filed) {
        if (row.action === "send" || row.action === "receive") hooks?.onTransferStored?.(row)
      }
      return result
    },
  }

  const requestStoreWrites: RequestStoreWrites = {
    async addIncomingRequest(input: IncomingRequestInput): Promise<{ inserted: boolean }> {
      const result = await requests.addIfAbsent({
        id: input.requestId,
        contactTag: input.requesterTag,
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
      approve: (address) => contacts.approveContact(address),
    }),
    resolveTag,
  }
}
