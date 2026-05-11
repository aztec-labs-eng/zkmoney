import { randomBytes } from "node:crypto"
import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { buildAztecFundTransfer } from "@obsidion/sdk"
import { loadOrCreateIdentity } from "../identity.ts"
import { createXmtpClient, sendPaymentMetadata } from "../xmtp.ts"
import { resolveTag } from "../ens.ts"

/** Default token used when --token is not supplied. Matches the USDC fixture
 * the wallet seeds in sandbox. */
const DEFAULT_TOKEN_ADDRESS =
  "0x0c8c7e67a3eccac31a00153678c30c5179f250c7302c2b9ee4c72dbd3b38f118"
const DEFAULT_TOKEN = { address: DEFAULT_TOKEN_ADDRESS, symbol: "USDC", decimals: 6 }

export interface SendBadMetadataOptions {
  tag: string
  recipient: string
  amountAtomic: string
  tokenAddress?: string
  config: ResolvedConfig
}

export async function runSendBadMetadata(opts: SendBadMetadataOptions): Promise<void> {
  if (!/^[1-9][0-9]*$/.test(opts.amountAtomic)) {
    throw new Error(`amountAtomic must be a positive integer, got "${opts.amountAtomic}"`)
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

  const token = opts.tokenAddress ? { address: opts.tokenAddress, decimals: 6 } : DEFAULT_TOKEN
  const fakeNoteHash = "0x" + randomBytes(32).toString("hex")
  const content = buildAztecFundTransfer({
    senderTag: identity.persisted.tag,
    noteHash: fakeNoteHash,
    token,
    amountAtomic: opts.amountAtomic,
    networkId: `aztec-${opts.config.network}`,
    memo: "[bad-metadata test message]",
  })

  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })
  log.info("sending hand-crafted (unverified) metadata", {
    from: identity.persisted.tag,
    toXmtpAddress: recipient.xmtpAddress,
    fakeNoteHash,
    amountAtomic: opts.amountAtomic,
  })
  const messageId = await sendPaymentMetadata(client, recipient.xmtpAddress, content)
  log.info("bad metadata sent", { messageId })
}
