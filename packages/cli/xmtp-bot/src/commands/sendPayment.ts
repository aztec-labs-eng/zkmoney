import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { buildAztecFundTransfer } from "@obsidion/sdk"
import { loadOrCreateIdentity } from "../identity.ts"
import { createXmtpClient, sendPaymentMetadata } from "../xmtp.ts"
import { resolveTag } from "../ens.ts"
import { ensureFunded, getOrCreateWallet } from "../aztec.ts"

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
  if (!recipient.xmtpInboxId) {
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

  await ensureFunded({ wallet, amount: opts.amount })

  log.info("performing tag-to-tag transfer", {
    from: identity.persisted.tag,
    to: opts.recipient,
    toL2Address: recipient.l2Address,
    amount: opts.amount,
    token: wallet.defaultTokenAddress,
  })
  const { txHash, amountAtomic } = await wallet.transferToTag({
    recipientL2Address: recipient.l2Address,
    amount: opts.amount,
  })
  log.info("transfer confirmed", { txHash, amountAtomic: amountAtomic.toString() })

  const content = buildAztecFundTransfer({
    senderTag: identity.persisted.tag,
    noteHash: txHash,
    token: {
      address: wallet.defaultTokenAddress,
      symbol: wallet.tokenSymbol,
      decimals: wallet.tokenDecimals,
    },
    amountAtomic: amountAtomic.toString(),
    networkId: `aztec-${opts.config.network}`,
  })

  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })
  const messageId = await sendPaymentMetadata(client, recipient.xmtpInboxId, content)
  log.info("payment metadata sent", { messageId, txHash })
}
