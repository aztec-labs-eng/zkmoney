import { toTransferEventMessage } from "@obsidion/sdk"

import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadOrCreateIdentity } from "../identity.ts"
import { getOrCreateWallet, type AztecWallet } from "../aztec.ts"
import { resolveTag } from "../ens.ts"
import { createXmtpClient, streamAllMessages } from "../xmtp.ts"

export interface ListenOptions {
  tag: string
  config: ResolvedConfig
}

/**
 * Subscribe to the bot's XMTP inbox and print incoming messages. For each
 * `AztecSendTransfer` payload that carries an `offchainEvent`, hydrate the
 * encoded JSON into a runtime `TokenTransferEventMessage`, resolve the
 * sender's tag → L2 address, and drive
 * `TokenService.consumeTransferEventAndVerifyClaims` against the local PXE.
 * Logs `kind: "payment-verify"` with `{ verified, ... }` so a single bot
 * instance can act as a fully-functional receiver for end-to-end tests.
 */
export async function runListen(opts: ListenOptions): Promise<void> {
  const identity = await loadOrCreateIdentity({
    tag: opts.tag,
    network: opts.config.network,
    fresh: false,
    home: opts.config.home,
  })

  log.info("bootstrapping aztec wallet for offchain-event verification")
  const wallet = await getOrCreateWallet({
    identity,
    nodeUrl: opts.config.aztecNodeUrl,
    network: opts.config.network,
    addressRegistryUrl: opts.config.addressRegistryUrl,
  })
  log.info("wallet ready", { l2Address: wallet.l2Address })

  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })

  log.info("listening", {
    tag: identity.persisted.tag,
    inboxId: client.inboxId,
    env: opts.config.xmtpEnv,
  })

  // Diagnostic: dump conversations after initial sync, then only log when the
  // set actually changes (a new DM appears, or one disappears). The periodic
  // sync still runs so node-sdk picks up new conversations — we just don't
  // spam the log when nothing's different.
  let lastSnapshotKey = ""
  const dumpConvos = async (label: string, force: boolean) => {
    try {
      await client.conversations.sync()
      const all = await client.conversations.list()
      const ids = all.map((c) => c.id)
      const key = `${ids.length}:${ids.slice().sort().join(",")}`
      if (!force && key === lastSnapshotKey) return
      lastSnapshotKey = key
      log.raw({
        kind: "conversation-snapshot",
        when: label,
        count: ids.length,
        ids,
      })
    } catch (err) {
      log.error("convo dump failed", {
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }
  await dumpConvos("after-initial-sync", true)
  const dumpInterval = setInterval(() => {
    void dumpConvos("change-detected", false)
  }, 10_000)

  const dispose = await streamAllMessages(client, {
    onText: (m) =>
      log.raw({
        kind: "text",
        senderInboxId: m.senderInboxId,
        body: m.body,
        sentAt: m.sentAt.toISOString(),
      }),
    onPayment: (m) => {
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
        hasOffchainEvent: m.content.offchainEvent !== undefined,
      })
      // Fire-and-forget verification — don't block the stream. Each
      // verification round-trips through ens-gateway + PXE so it can take
      // a few seconds; serializing the stream behind it would mask real
      // delivery throughput.
      void verifyPayment(wallet, m.content, opts.config).catch((err) => {
        log.error("verify-payment failed", {
          message: err instanceof Error ? err.message : String(err),
        })
      })
    },
    onConnectBack: (m) =>
      log.raw({
        kind: "connect-back",
        senderInboxId: m.senderInboxId,
        uuid: m.content.uuid,
        version: m.content.version,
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

/**
 * Resolve the sender tag → L2 address, hydrate the offchain event, and
 * call the wallet's `verifyOffchainEvent`. Logs a single
 * `kind: "payment-verify"` line summarizing the outcome.
 *
 * Skip reasons are surfaced explicitly so the operator can tell
 * "no offchain event in payload" apart from "verify returned false".
 */
async function verifyPayment(
  wallet: AztecWallet,
  content: {
    senderTag: string
    amount: string
    offchainEvent?: NonNullable<unknown>
  } & Record<string, unknown>,
  config: ResolvedConfig,
): Promise<void> {
  const txHash =
    typeof (content.offchainEvent as { txHash?: string } | undefined)?.txHash === "string"
      ? (content.offchainEvent as { txHash: string }).txHash
      : undefined

  if (!content.offchainEvent) {
    log.raw({
      kind: "payment-verify",
      verified: false,
      reason: "no-offchain-event",
      senderTag: content.senderTag,
      txHash,
    })
    return
  }

  const sender = await resolveTag({
    tag: content.senderTag,
    rollupId: config.rollupId,
    gatewayUrl: config.ensGatewayUrl,
  })
  if (!sender) {
    log.raw({
      kind: "payment-verify",
      verified: false,
      reason: "sender-tag-unresolvable",
      senderTag: content.senderTag,
      txHash,
    })
    return
  }

  let message
  try {
    message = toTransferEventMessage(
      content.offchainEvent as Parameters<typeof toTransferEventMessage>[0],
    )
  } catch (err) {
    log.raw({
      kind: "payment-verify",
      verified: false,
      reason: "offchain-event-hydration-failed",
      senderTag: content.senderTag,
      txHash,
      error: err instanceof Error ? err.message : String(err),
    })
    return
  }

  const verified = await wallet.verifyOffchainEvent({
    senderL2Address: sender.l2Address,
    amountAtomic: content.amount,
    message,
  })

  log.raw({
    kind: "payment-verify",
    verified,
    senderTag: content.senderTag,
    senderL2Address: sender.l2Address,
    recipientL2Address: wallet.l2Address,
    amountAtomic: content.amount,
    blockNumber: message.blockNumber,
    txHash: message.txHash.toString(),
  })
}
