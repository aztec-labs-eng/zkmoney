import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { buildAztecSendTransfer } from "@obsidion/sdk"
import { ContactStorage } from "@obsidion/front-core/dist/core/storages/ContactStorage.js"
import { loadOrCreateIdentity } from "../identity.ts"
import { createXmtpClient, sendPaymentMetadata } from "../xmtp.ts"
import { resolveRecipient } from "../contacts.ts"
import { botStorage } from "../pipeline/fileStorage.ts"
import { makeResolveTag } from "../pipeline/mount.ts"

/** Default token used when --token is not supplied. Matches the BOLD fixture
 * the wallet seeds in sandbox. Exception to the per-network decimals rule: this
 * is a synthetic bad-metadata payload (`amountAtomic` is pre-atomized by the
 * caller), so the decimals field is a fixed fixture value, not network-derived. */
const DEFAULT_TOKEN_ADDRESS =
  "0x0c8c7e67a3eccac31a00153678c30c5179f250c7302c2b9ee4c72dbd3b38f118"
const DEFAULT_TOKEN = { address: DEFAULT_TOKEN_ADDRESS, symbol: "BOLD", decimals: 6 }

export interface SendBadMetadataOptions {
  tag: string
  recipient: string
  amountAtomic: string
  tokenAddress?: string
  config: ResolvedConfig
}

/**
 * Sends a 2.0 send-transfer XMTP payload with a synthetic `txHash` that
 * does not correspond to any real on-chain tx. The recipient's verifier
 * scopes its `getPrivateEvents` query by this hash, finds no matching
 * event, eventually exhausts the soft retry budget, and synthesizes
 * `verifier-rejected-final`. Use this command to exercise the
 * recipient's "unverifiable bubble" rendering policy.
 *
 * (Under 1.1 this command shipped a payload with no `offchainEvent`,
 * which the receiver's step-1 gate immediately rejected. The 2.0 codec
 * requires `txHash`, so the "bad metadata" shape is now a hash that
 * doesn't resolve, not a missing field.)
 */
export async function runSendBadMetadata(opts: SendBadMetadataOptions): Promise<void> {
  if (!/^[1-9][0-9]*$/.test(opts.amountAtomic)) {
    throw new Error(`amountAtomic must be a positive integer, got "${opts.amountAtomic}"`)
  }

  const storage = botStorage(opts.config, opts.tag)
  const recipient = await resolveRecipient({
    recipient: opts.recipient,
    contacts: ContactStorage.get(storage),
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

  const token = opts.tokenAddress ? { address: opts.tokenAddress, decimals: 6 } : DEFAULT_TOKEN
  // Synthetic 32-byte hash that will not resolve to any on-chain tx.
  const fakeTxHash =
    "0x" +
    Array.from({ length: 32 }, () =>
      Math.floor(Math.random() * 256)
        .toString(16)
        .padStart(2, "0"),
    ).join("")
  const content = buildAztecSendTransfer({
    senderTag: identity.persisted.tag,
    token,
    amountAtomic: opts.amountAtomic,
    networkId: `aztec-${opts.config.network}`,
    memo: "[bad-metadata test message]",
    txHash: fakeTxHash,
  })

  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })
  log.info("sending unverifiable metadata (fake txHash)", {
    from: identity.persisted.tag,
    toXmtpAddress: recipient.xmtpAddress,
    amountAtomic: opts.amountAtomic,
    fakeTxHash,
  })
  const messageId = await sendPaymentMetadata(client, recipient.xmtpAddress, content)
  log.info("bad metadata sent", { messageId })
}
