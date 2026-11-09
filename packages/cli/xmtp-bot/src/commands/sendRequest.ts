import { Fr } from "@aztec-labs/aztec.js/fields"
import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { createContacts } from "@obsidion/front-core/dist/engine/contacts.js"
import { createTransfers } from "@obsidion/front-core/dist/engine/transfers.js"
import { RequestBroadcaster } from "@obsidion/front-core/dist/xmtp/RequestBroadcaster.js"
import { loadOrCreateIdentity } from "../identity.ts"
import { getOrCreateWallet } from "../aztec.ts"
import { createXmtpClient } from "../xmtp.ts"
import { NodeXmtpClient } from "../pipeline/nodeXmtpClient.ts"
import { resolveRecipient } from "../contacts.ts"
import { botStorage } from "../pipeline/fileStorage.ts"
import { botRequests, makeResolveTag } from "../pipeline/mount.ts"

export interface SendRequestOptions {
  tag: string
  recipient: string
  /** Human-readable amount, e.g. "5". */
  amount: string
  note?: string
  config: ResolvedConfig
}

/**
 * Request money from a peer: announce an `AztecPaymentRequest` over XMTP and
 * record the outgoing row locally so the fulfilled/declined signal (received
 * by `listen`) has a request to flip.
 */
export async function runSendRequest(opts: SendRequestOptions): Promise<void> {
  if (!/^\d+(\.\d+)?$/.test(opts.amount) || Number(opts.amount) <= 0) {
    throw new Error(`amount must be a positive number, got "${opts.amount}"`)
  }

  const storage = botStorage(opts.config, opts.tag)
  const recipient = await resolveRecipient({
    recipient: opts.recipient,
    contacts: createContacts({ db: storage.db, now: Date.now }),
    storage,
    resolveTag: makeResolveTag(opts.config),
  })
  if (!recipient.xmtpAddress) {
    throw new Error(`Recipient "${opts.recipient}" has no known XMTP handle`)
  }

  const identity = await loadOrCreateIdentity({
    tag: opts.tag,
    network: opts.config.network,
    fresh: false,
    home: opts.config.home,
  })
  const wallet = await getOrCreateWallet({
    identity,
    nodeUrl: opts.config.aztecNodeUrl,
    network: opts.config.network,
    snapshot: opts.config.snapshot,
    oxidePointer: opts.config.oxidePointer,
    l1RpcUrl: opts.config.l1RpcUrl,
  })

  const { parseUnits } = await import("viem")
  const amountAtomic = parseUnits(opts.amount, wallet.tokenDecimals)
  // A field: the fulfilling send carries it in the on-chain `Transfer.meta`.
  const requestId = Fr.random().toString()
  const networkId = `aztec-${opts.config.network}`

  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })
  const xmtp = new NodeXmtpClient(client, identity.persisted.xmtpAddress)
  const status = await new RequestBroadcaster(xmtp).announce({
    recipientXmtpAddress: recipient.xmtpAddress,
    requestId,
    requesterTag: identity.persisted.tag,
    amountAtomic,
    token: {
      address: wallet.defaultTokenAddress,
      symbol: wallet.tokenSymbol,
      decimals: wallet.tokenDecimals,
    },
    networkId,
    note: opts.note,
  })
  if (status.status !== "sent") {
    throw new Error(`request announce ${status.status}: ${JSON.stringify(status)}`)
  }

  // Outgoing row: listen reads it paid once a receive carrying its id lands, or declined.
  const transfers = createTransfers({ db: storage.db, now: Date.now })
  await botRequests(storage.db, transfers).requests.addIfAbsent({
    id: requestId,
    contactTag: opts.recipient,
    amount: Number(opts.amount),
    asset: wallet.tokenSymbol,
    direction: "outgoing",
    status: "pending",
    createdAt: Date.now(),
    kind: "contact",
    tokenAddress: wallet.defaultTokenAddress,
    amountAtomic: amountAtomic.toString(),
    tokenDecimals: wallet.tokenDecimals,
    note: opts.note,
    networkId,
  })

  log.raw({
    kind: "request-sent",
    requestId,
    to: opts.recipient,
    amountAtomic: amountAtomic.toString(),
    messageId: status.messageId,
  })
}
