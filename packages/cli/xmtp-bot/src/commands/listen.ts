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

  // Diagnostic: dump conversations after initial sync + on a loop.
  const dumpConvos = async (label: string) => {
    try {
      await client.conversations.sync()
      const all = await client.conversations.list()
      log.raw({
        kind: "conversation-snapshot",
        when: label,
        count: all.length,
        ids: all.map((c) => c.id),
      })
    } catch (err) {
      log.error("convo dump failed", {
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }
  await dumpConvos("after-initial-sync")
  const dumpInterval = setInterval(() => {
    void dumpConvos("periodic")
  }, 10_000)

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
        txHash: m.content.offchainEvent?.txHash,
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
      clearInterval(dumpInterval)
      await dispose()
      resolve()
    }
    process.once("SIGINT", shutdown)
    process.once("SIGTERM", shutdown)
  })
}
