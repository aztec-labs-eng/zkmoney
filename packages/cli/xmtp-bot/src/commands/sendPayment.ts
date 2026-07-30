import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { buildAztecSendTransfer } from "@obsidion/sdk"
import { ContactStorage } from "@obsidion/front-core/dist/core/storages/ContactStorage.js"
import { loadOrCreateIdentity } from "../identity.ts"
import { createXmtpClient, sendPaymentMetadata } from "../xmtp.ts"
import { getOrCreateWallet } from "../aztec.ts"
import { resolveRecipient } from "../contacts.ts"
import { botStorage } from "../pipeline/fileStorage.ts"
import { makeResolveTag } from "../pipeline/mount.ts"

export interface SendPaymentOptions {
  tag: string
  recipient: string
  /** Human-readable amount, e.g. "10" for 10 BOLD. Decimals OK. */
  amount: string
  config: ResolvedConfig
}

export async function runSendPayment(opts: SendPaymentOptions): Promise<void> {
  if (!/^\d+(\.\d+)?$/.test(opts.amount) || Number(opts.amount) <= 0) {
    throw new Error(`amount must be a positive number, got "${opts.amount}"`)
  }

  const storage = botStorage(opts.config, opts.tag)
  const recipient = await resolveRecipient({
    recipient: opts.recipient,
    contacts: ContactStorage.get(storage),
    storage,
    resolveTag: makeResolveTag(opts.config),
  })
  if (!recipient.xmtpAddress) {
    throw new Error(
      `Recipient "${opts.recipient}" has no known XMTP handle (no Registry binding and no ` +
        `handshake-learned one) — cannot deliver the transfer message.`,
    )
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
    l1RpcUrl: opts.config.l1RpcUrl,
    oxideManifestUrl: opts.config.oxideManifestUrl,
    oxideManifestVersion: opts.config.oxideManifestVersion,
  })

  // NOTE: the previous `ensureFunded({ wallet, amount })` call has been
  // removed (the legacy bridge faucet drip is gone); the wallet must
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
  const { txHash, amountAtomic } = await wallet.transferToTag({
    recipientL2Address: recipient.l2Address,
    amount: opts.amount,
  })
  log.info("transfer confirmed", { txHash, amountAtomic: amountAtomic.toString() })

  // Under codec 2.0 the wire shape carries `txHash` as a required
  // top-level field; the recipient discovers the on-chain TransferEvent
  // via PXE sync and verifies via `TokenService.verifyTransferClaims`.
  const content = buildAztecSendTransfer({
    senderTag: identity.persisted.tag,
    token: {
      address: wallet.defaultTokenAddress,
      symbol: wallet.tokenSymbol,
      decimals: wallet.tokenDecimals,
    },
    amountAtomic: amountAtomic.toString(),
    networkId: `aztec-${opts.config.network}`,
    txHash,
  })

  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })
  const messageId = await sendPaymentMetadata(client, recipient.xmtpAddress, content)
  log.info("payment metadata sent", { messageId, txHash })
}
