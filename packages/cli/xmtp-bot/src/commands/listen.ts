import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadOrCreateIdentity } from "../identity.ts"
import { createXmtpClient, streamAllMessages } from "../xmtp.ts"

export interface ListenOptions {
  tag: string
  config: ResolvedConfig
}

export async function runListen(opts: ListenOptions): Promise<void> {
  const identity = await loadOrCreateIdentity({
    tag: opts.tag,
    network: opts.config.network,
    fresh: false,
    home: opts.config.home,
  })
  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })

  log.info("listening", {
    tag: identity.persisted.tag,
    inboxId: client.inboxId,
    env: opts.config.xmtpEnv,
  })

  const dispose = await streamAllMessages(client, {
    onText: (m) =>
      log.raw({
        kind: "text",
        senderInboxId: m.senderInboxId,
        body: m.body,
        sentAt: m.sentAt.toISOString(),
      }),
    onPayment: (m) =>
      log.raw({
        kind: "payment",
        senderInboxId: m.senderInboxId,
        senderTag: m.content.senderTag,
        amount: m.content.amount,
        decimals: m.content.decimals,
        token: m.content.token,
        tokenSymbol: m.content.tokenSymbol,
        noteHash: m.content.noteHash,
        memo: m.content.memo,
        sentAt: m.sentAt.toISOString(),
      }),
    onUnknown: (m) =>
      log.raw({
        kind: "unknown",
        senderInboxId: m.senderInboxId,
        contentType: m.contentType,
        sentAt: m.sentAt.toISOString(),
      }),
    onError: (err) => log.error("stream error", { message: err.message }),
  })

  await new Promise<void>((resolve) => {
    const shutdown = async () => {
      log.info("shutting down")
      await dispose()
      resolve()
    }
    process.once("SIGINT", shutdown)
    process.once("SIGTERM", shutdown)
  })
}
