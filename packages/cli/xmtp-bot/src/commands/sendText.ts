import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadOrCreateIdentity } from "../identity.ts"
import { createXmtpClient, sendText } from "../xmtp.ts"
import { resolveByTag } from "../registry.ts"

export interface SendTextOptions {
  tag: string
  recipient: string
  message: string
  config: ResolvedConfig
}

export async function runSendText(opts: SendTextOptions): Promise<void> {
  const recipient = await resolveByTag({
    tag: opts.recipient,
    registryUrl: opts.config.xmtpRegistryUrl,
  })
  if (!recipient || !recipient.xmtpInboxId) {
    throw new Error(`Recipient tag "${opts.recipient}" not found in xmtp-registry`)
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
    toInbox: recipient.xmtpInboxId,
    message: opts.message,
  })
  const messageId = await sendText(client, recipient.xmtpInboxId, opts.message)
  log.info("text sent", { messageId })
}
