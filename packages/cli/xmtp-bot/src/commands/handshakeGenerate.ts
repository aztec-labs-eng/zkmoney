import { HandshakeConnectService, type HandshakeConnectPayload } from "@obsidion/sdk"

import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadExistingIdentity } from "../identity.ts"
import { createXmtpClient, streamAllMessages } from "../xmtp.ts"
import { CONNECT_FORMAT_VERSION, buildConnectLink } from "../handshake.ts"
import { renderQrToTerminal } from "../qr.ts"
import { Fr } from "@aztec/aztec.js/fields"
import type { Address } from "viem"

export interface HandshakeGenerateOptions {
  tag: string
  config: ResolvedConfig
  /** Wait for the scanner's connect-back (default true). `--no-wait` mints + exits. */
  wait: boolean
  /** Render the QR in the terminal (default true). `--no-qr` prints the link only. */
  qr: boolean
  /** Optional connect TTL hint in ms (server clamps to [1min, 7d]). */
  ttlMs?: number
}

/**
 * Act as the *sharer* in the QR contact handshake: mint a fresh encrypted connect,
 * print its `…zk.money/connect#<handle>.<key>` link, render a scannable QR in the
 * terminal, and (unless `--no-wait`) listen for the scanner's XMTP connect-back,
 * revoking the connect on redeem — exactly what the mobile generate-side does. This
 * lets you test the phone's *scanner* path (scan → add contact → connect back)
 * with no second device.
 *
 * `l2Address` is read from the persisted identity (populated once the wallet has
 * bootstrapped via `register` / `balance` / etc.); when absent the connect is
 * minted handle-only and the scanner adds the bot as an XMTP-handle contact.
 */
export async function runHandshakeGenerate(opts: HandshakeGenerateOptions): Promise<void> {
  const identity = await loadExistingIdentity({
    tag: opts.tag,
    network: opts.config.network,
    home: opts.config.home,
  })

  const service = new HandshakeConnectService({
    paylinkStorageUrl: opts.config.paylinkStorageUrl || undefined,
  })

  // Create the XMTP client BEFORE minting so the bot's inbox exists and is
  // messageable on this env — the scanner checks reachability before sending the
  // connect-back, and we need a live stream to catch it.
  log.info("creating XMTP client", { env: opts.config.xmtpEnv, dbPath: identity.dbPath })
  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })

  const xmtpHandle = identity.persisted.xmtpAddress as Address
  const l2Address = identity.persisted.l2Address
  const uuid = Fr.random().toString()

  const payload: HandshakeConnectPayload = {
    version: `${CONNECT_FORMAT_VERSION}:${opts.config.network}`,
    xmtpHandle,
    uuid,
    time: Date.now(),
  }
  if (l2Address) payload.l2Address = l2Address

  const { handle, key, deletionKey } = await service.create(payload, opts.ttlMs)
  const link = buildConnectLink(identity.persisted.tag, handle, key)

  log.info("handshake connect minted", {
    uuid,
    handle,
    xmtpHandle,
    l2Address: l2Address ?? "(none — handle-only contact)",
    paylinkStorageUrl: opts.config.paylinkStorageUrl || "(SDK default)",
    inboxId: client.inboxId,
  })

  // Print the link + QR to stdout directly so they're readable regardless of
  // the structured-logging mode.
  process.stdout.write(`\nHandshake link (scan with the app's QR scanner):\n  ${link}\n\n`)
  if (opts.qr) {
    const art = await renderQrToTerminal(link)
    if (art) {
      process.stdout.write(art + "\n")
    } else {
      log.warn("QR rendering unavailable — printing the link only", {
        hint: "install the optional dependency: pnpm --filter @obsidion/xmtp-bot add qrcode",
      })
    }
  }

  if (!opts.wait) {
    log.info(
      "minted; not waiting for connect-back (--no-wait). Connect stays live until redeemed or TTL.",
      {
        handle,
      },
    )
    return
  }

  log.info("waiting for connect-back — scan the QR with the app (Ctrl-C to stop)", { uuid })

  let settled = false
  let redeemed = false

  await new Promise<void>((resolve) => {
    let dispose: (() => Promise<void>) | undefined

    const finish = async (reason: string): Promise<void> => {
      if (settled) return
      settled = true
      log.info("shutting down handshake-generate", { reason })
      if (dispose) await dispose().catch(() => {})
      // Best-effort cleanup: revoke an un-redeemed connect on exit so we don't leave
      // it dangling. Idempotent server-side (already-gone → success).
      if (!redeemed) {
        try {
          await service.delete(handle, deletionKey)
          log.info("revoked un-redeemed connect on exit", { handle })
        } catch (err) {
          log.warn("failed to revoke connect on exit (will expire via TTL)", {
            handle,
            message: err instanceof Error ? err.message : String(err),
          })
        }
      }
      resolve()
    }

    streamAllMessages(client, {
      onConnectBack: (m) => {
        if (m.content.uuid !== uuid) {
          log.debug("connect-back for a different uuid (ignored)", { got: m.content.uuid })
          return
        }
        redeemed = true
        log.raw({
          kind: "connect-back-received",
          senderInboxId: m.senderInboxId,
          uuid: m.content.uuid,
          version: m.content.version,
          sentAt: m.sentAt.toISOString(),
        })
        // Revoke the connect (single-use), mirroring the sharer-side
        // ConnectBackReceiver, then shut down.
        void service
          .delete(handle, deletionKey)
          .then(() => log.info("connect revoked — handshake complete", { handle }))
          .catch((err) =>
            log.warn("connect revoke failed after connect-back (will expire via TTL)", {
              handle,
              message: err instanceof Error ? err.message : String(err),
            }),
          )
          .finally(() => void finish("connect-back-received"))
      },
      onText: (m) => log.debug("text", { senderInboxId: m.senderInboxId, body: m.body }),
      onPayment: (m) => log.debug("payment", { senderInboxId: m.senderInboxId }),
      onUnknown: (m) =>
        log.debug("unknown", { senderInboxId: m.senderInboxId, contentType: m.contentType }),
      onError: (err) => log.error("stream error", { message: err.message }),
    })
      .then((d) => {
        dispose = d
      })
      .catch((err) => {
        log.error("failed to start message stream", {
          message: err instanceof Error ? err.message : String(err),
        })
        void finish("stream-start-failed")
      })

    process.once("SIGINT", () => void finish("SIGINT"))
    process.once("SIGTERM", () => void finish("SIGTERM"))
  })
}
