/**
 * Auto-respond policy for `listen`: pay incoming requests within the cap
 * (local send → request-fulfilled signal → transfer message), log everything
 * as JSON lines. Over-cap or unaffordable requests are held for the operator.
 */

import { buildAztecSendTransfer } from "@obsidion/sdk"
import { RequestBroadcaster } from "@obsidion/front-core/dist/xmtp/RequestBroadcaster.js"
import { TransferBroadcaster } from "@obsidion/front-core/dist/xmtp/TransferBroadcaster.js"
import type { IncomingRequestInput } from "@obsidion/front-core/dist/xmtp/requestReceiverTypes.js"
import type { RequestStorage } from "@obsidion/front-core/dist/core/storages/RequestStorage.js"
import type { AztecWallet } from "./aztec.ts"
import type { NodeXmtpClient } from "./pipeline/nodeXmtpClient.ts"
import type { InboxPipeline } from "./pipeline/mount.ts"
import { lookupXmtpBinding } from "./contacts.ts"
import type { FileStorageAdapter } from "./pipeline/fileStorage.ts"
import { log } from "./log.ts"

export interface AutoRespondOptions {
  wallet: AztecWallet
  xmtp: NodeXmtpClient
  pipeline: InboxPipeline
  storage: FileStorageAdapter
  requests: RequestStorage
  /** The bot's own tag label (wire senderTag on the fulfillment transfer message). */
  tag: string
  networkId: string
  /** Max atomic units auto-paid per request; 0 disables auto-pay. */
  autoPayMax: bigint
}

/** Resolve the requester's XMTP handle: Registry binding first, handshake-learned fallback. */
async function requesterXmtp(
  opts: AutoRespondOptions,
  requesterTag: string,
): Promise<string | null> {
  try {
    const resolution = await opts.pipeline.resolveTag(requesterTag)
    if (resolution.status === "resolved" && resolution.xmtpAddress) return resolution.xmtpAddress
  } catch {
    // fall through to the local binding
  }
  return lookupXmtpBinding(opts.storage, requesterTag)
}

export async function handleIncomingRequest(
  opts: AutoRespondOptions,
  input: IncomingRequestInput,
): Promise<void> {
  const amount = BigInt(input.amountAtomic)
  if (opts.autoPayMax <= 0n || amount <= 0n || amount > opts.autoPayMax) {
    log.raw({
      kind: "request-held",
      requestId: input.requestId,
      requesterTag: input.requesterTag,
      amountAtomic: input.amountAtomic,
      reason: opts.autoPayMax <= 0n ? "auto-pay-disabled" : amount <= 0n ? "open-amount" : "over-cap",
      autoPayMax: opts.autoPayMax.toString(),
    })
    return
  }

  const balance = await opts.wallet.getBalance()
  if (balance < amount) {
    log.raw({
      kind: "request-held",
      requestId: input.requestId,
      requesterTag: input.requesterTag,
      amountAtomic: input.amountAtomic,
      reason: "insufficient-balance",
      balance: balance.toString(),
    })
    return
  }

  let resolution
  try {
    resolution = await opts.pipeline.resolveTag(input.requesterTag)
  } catch (err) {
    log.raw({
      kind: "request-held",
      requestId: input.requestId,
      requesterTag: input.requesterTag,
      reason: "requester-unresolvable",
      message: err instanceof Error ? err.message : String(err),
    })
    return
  }
  if (resolution.status !== "resolved") {
    log.raw({
      kind: "request-held",
      requestId: input.requestId,
      requesterTag: input.requesterTag,
      reason: `requester-${resolution.status}`,
    })
    return
  }

  // Pay: human-readable amount for transferToTag (it parses by token decimals).
  // formatUnits keeps 1e18-scale values exact where float math would drift.
  const { formatUnits } = await import("viem")
  const human = formatUnits(amount, opts.wallet.tokenDecimals)
  const { txHash } = await opts.wallet.transferToTag({
    recipientL2Address: resolution.l2Address,
    amount: human,
  })
  await opts.requests.applyStatus(input.requestId, "fulfilled", txHash)

  const peerXmtp = resolution.xmtpAddress ?? (await requesterXmtp(opts, input.requesterTag))
  if (!peerXmtp) {
    log.raw({
      kind: "request-paid",
      requestId: input.requestId,
      txHash,
      warning: "no-xmtp-handle: paid on-chain but could not signal fulfillment",
    })
    return
  }

  const requestBroadcaster = new RequestBroadcaster(opts.xmtp)
  await requestBroadcaster.signalFulfilled({
    recipientXmtpAddress: peerXmtp,
    requestId: input.requestId,
    fulfillmentTxHash: txHash,
    networkId: opts.networkId,
  })
  // Also ship the transfer message so the requester's chat shows the verified payment.
  const transferBroadcaster = new TransferBroadcaster(opts.xmtp)
  await transferBroadcaster.broadcast({
    recipientXmtpAddress: peerXmtp,
    senderTag: opts.tag,
    token: {
      address: opts.wallet.defaultTokenAddress,
      symbol: opts.wallet.tokenSymbol,
      decimals: opts.wallet.tokenDecimals,
    },
    amountAtomic: amount,
    networkId: opts.networkId,
    txHash,
  })

  log.raw({
    kind: "request-paid",
    requestId: input.requestId,
    requesterTag: input.requesterTag,
    amountAtomic: input.amountAtomic,
    txHash,
    balanceAfter: (await opts.wallet.getBalance()).toString(),
  })
}

// buildAztecSendTransfer is re-exported for tests asserting the fulfillment wire shape.
export { buildAztecSendTransfer }
