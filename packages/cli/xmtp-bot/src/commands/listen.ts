import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadOrCreateIdentity } from "../identity.ts"
import { getOrCreateWallet } from "../aztec.ts"
import { createXmtpClient, streamAllMessages } from "../xmtp.ts"
import { NodeXmtpClient } from "../pipeline/nodeXmtpClient.ts"
import { buildInboxPipeline } from "../pipeline/mount.ts"
import { botStorage } from "../pipeline/fileStorage.ts"
import { handleIncomingRequest } from "../autoRespond.ts"
import { createPace } from "@obsidion/core/cadence"
import { createCatchUp } from "@obsidion/front-core/dist/engine/catchUp.js"
import { createMilestones } from "@obsidion/front-core/dist/engine/milestones.js"
import { startRuntime } from "@obsidion/front-core/dist/engine/runtime.js"
import { memoryStore } from "@obsidion/front-core/dist/engine/store.js"
import { transferScanTask } from "@obsidion/front-core/dist/engine/transferScan.js"

export interface ListenOptions {
  tag: string
  config: ResolvedConfig
  /** Max atomic units auto-paid per incoming request; 0 disables, undefined = 1000 tokens. */
  autoPayMax?: bigint
}

/**
 * Run the bot as a full counterparty: mount front-core's inbox pipeline
 * (verified transfer receive with spendable notes, payment requests) over the node adapters, auto-pay capped requests, and
 * print every event as a JSON line.
 */
export async function runListen(opts: ListenOptions): Promise<void> {
  const identity = await loadOrCreateIdentity({
    tag: opts.tag,
    network: opts.config.network,
    fresh: false,
    home: opts.config.home,
  })

  log.info("bootstrapping aztec wallet")
  const wallet = await getOrCreateWallet({
    identity,
    nodeUrl: opts.config.aztecNodeUrl,
    network: opts.config.network,
    snapshot: opts.config.snapshot,
    oxidePointer: opts.config.oxidePointer,
    l1RpcUrl: opts.config.l1RpcUrl,
  })

  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })
  const xmtp = new NodeXmtpClient(client, identity.persisted.xmtpAddress)
  const storage = botStorage(opts.config, opts.tag)
  const networkId = `aztec-${opts.config.network}`
  // Default cap is decimals-aware: 1000 whole tokens of whatever the deployment uses.
  const autoPayMax = opts.autoPayMax ?? 1000n * 10n ** BigInt(wallet.tokenDecimals)

  const status = async (event: string) => {
    try {
      const [balance, contacts, pending] = await Promise.all([
        wallet.getBalance(),
        pipeline.contacts.all().then((e) => e.length),
        pipeline.requests.view.get().filter((r) => r.status === "pending").length,
      ])
      log.raw({
        kind: "status",
        event,
        balance: balance.toString(),
        contacts,
        pendingRequests: pending,
      })
    } catch (err) {
      log.warn("status probe failed", { message: err instanceof Error ? err.message : String(err) })
    }
  }

  const pipeline = buildInboxPipeline({
    wallet,
    xmtp,
    storage,
    config: opts.config,
    tag: identity.persisted.tag,
    hooks: {
      onTransferStored: (row) => {
        log.raw({ kind: "transfer-verified", ...row })
        void status("transfer-verified")
      },
      onIncomingRequest: (input) => {
        log.raw({ kind: "request-received", ...input })
        void handleIncomingRequest(
          {
            wallet,
            xmtp,
            pipeline,
            storage,
            tag: identity.persisted.tag,
            networkId,
            autoPayMax,
          },
          input,
        ).catch((err) =>
          log.error("auto-pay failed", {
            requestId: input.requestId,
            message: err instanceof Error ? err.message : String(err),
          }),
        )
      },
      onRequestStatus: (requestId, requestStatus, txHash) => {
        log.raw({
          kind: "request-status",
          requestId,
          status: requestStatus,
          txHash: txHash ?? null,
        })
        void status("request-status")
      },
    },
  })

  log.info("listening", {
    tag: identity.persisted.tag,
    inboxId: client.inboxId,
    env: opts.config.xmtpEnv,
    autoPayMax: autoPayMax.toString(),
  })

  await pipeline.driver.start()
  void pipeline.driver.startStream()
  await pipeline.driver.pollNow()
  // Chain-native transfer ingest — the scanner is the only receive path for transfers.
  const scanContext = {
    accountAddress: wallet.l2Address,
    accountTag: identity.persisted.tag,
    networkId: wallet.backend.networkId,
  }
  const scan = transferScanTask({}, (pass) => pipeline.scanner.pass(scanContext, pass))
  const runtime = startRuntime([scan, pipeline.payerApprovals], {
    db: storage.db,
    milestones: createMilestones({ catchUp: createCatchUp(), sinceLoad: () => performance.now() }),
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: Date.now,
    sinceLoad: () => performance.now(),
  })
  await runtime.wake(scan)
  await status("ready")

  // Parallel raw stream for terminal chat visibility only — the driver owns all
  // typed-content processing and state; this logs text and unknown types.
  const dispose = await streamAllMessages(client, {
    onText: (m) =>
      log.raw({
        kind: "text",
        senderInboxId: m.senderInboxId,
        body: m.body,
        sentAt: m.sentAt.toISOString(),
      }),
    onConnectBack: () => {},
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
      runtime.stop()
      pipeline.driver.stop?.()
      resolve()
    }
    process.once("SIGINT", shutdown)
    process.once("SIGTERM", shutdown)
  })
}
