import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { buildAztecSendTransfer } from "@obsidion/sdk"
import { loadOrCreateIdentity } from "../identity.ts"
import { createXmtpClient, sendPaymentMetadata } from "../xmtp.ts"
import { resolveTag } from "../ens.ts"
import { getOrCreateWallet } from "../aztec.ts"

export interface SendPaymentOptions {
  tag: string
  recipient: string
  /** Human-readable amount, e.g. "10" for 10 USDC. Decimals OK. */
  amount: string
  config: ResolvedConfig
}

export async function runSendPayment(opts: SendPaymentOptions): Promise<void> {
  if (!/^\d+(\.\d+)?$/.test(opts.amount) || Number(opts.amount) <= 0) {
    throw new Error(`amount must be a positive number, got "${opts.amount}"`)
  }

  const recipient = await resolveTag({
    tag: opts.recipient,
    rollupId: opts.config.rollupId,
    gatewayUrl: opts.config.ensGatewayUrl,
  })
  if (!recipient) {
    throw new Error(`Recipient tag "${opts.recipient}" not found in ens-gateway`)
  }
  if (!recipient.xmtpAddress) {
    throw new Error(`Recipient tag "${opts.recipient}" has no xmtp binding`)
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
    addressRegistryUrl: opts.config.addressRegistryUrl,
  })

  // NOTE: the previous `ensureFunded({ wallet, amount })` call has been
  // removed in U7. `TokenBridgeService.dripToken` is gone; the wallet must
  // be pre-funded via the L1-deposit flow or an out-of-band step before
  // calling `transferToTag`. This is a known regression for the xmtp-bot
  // test/dev path; a follow-up PR will add a relayer-mint-driven seeding
  // helper.

  log.info("performing tag-to-tag transfer", {
    from: identity.persisted.tag,
    to: opts.recipient,
    toL2Address: recipient.l2Address,
    amount: opts.amount,
    token: wallet.defaultTokenAddress,
  })
  const { txHash, amountAtomic, transferEventMessage } = await wallet.transferToTag({
    recipientL2Address: recipient.l2Address,
    amount: opts.amount,
  })
  log.info("transfer confirmed", { txHash, amountAtomic: amountAtomic.toString() })

  if (!transferEventMessage) {
    throw new Error(
      "send-payment aborted: TokenService.sendToken did not emit an offchain " +
        "transfer event for this tx. Without it the recipient's receiver " +
        "pipeline rejects on the offchainEvent-presence gate. Use " +
        "send-bad-metadata if you intentionally want to exercise that path.",
    )
  }

  const content = buildAztecSendTransfer({
    senderTag: identity.persisted.tag,
    token: {
      address: wallet.defaultTokenAddress,
      symbol: wallet.tokenSymbol,
      decimals: wallet.tokenDecimals,
    },
    amountAtomic: amountAtomic.toString(),
    networkId: `aztec-${opts.config.network}`,
    offchainEvent: transferEventMessage,
  })

  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })
  const messageId = await sendPaymentMetadata(client, recipient.xmtpAddress, content)
  log.info("payment metadata sent", { messageId, txHash })
}
