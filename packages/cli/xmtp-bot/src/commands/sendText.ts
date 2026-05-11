import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadOrCreateIdentity } from "../identity.ts"
import { createXmtpClient, sendText } from "../xmtp.ts"
import { resolveTag } from "../ens.ts"

export interface SendTextOptions {
  tag: string
  recipient: string
  message: string
  config: ResolvedConfig
}

export async function runSendText(opts: SendTextOptions): Promise<void> {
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
  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })

  log.info("sending text", {
    from: identity.persisted.tag,
    toXmtpAddress: recipient.xmtpAddress,
    message: opts.message,
  })
  const messageId = await sendText(client, recipient.xmtpAddress, opts.message)
  log.info("text sent", { messageId })
}
