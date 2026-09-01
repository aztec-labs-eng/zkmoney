import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadExistingIdentity } from "../identity.ts"
import { createXmtpClient, streamAllMessages } from "../xmtp.ts"
import {
  CONNECT_FORMAT_VERSION,
  buildHandshakeLink,
  HANDSHAKE_LINK_BASE_URL,
  encodeInline,
  type HandshakeInlinePacket,
} from "../handshake.ts"
import { renderQrToTerminal } from "../qr.ts"
import type { Address } from "viem"
import { v4 as uuidv4 } from "uuid"

export interface HandshakeGenerateOptions {
  tag: string
  config: ResolvedConfig
  /** Wait for the scanner's connect-back (default true). `--no-wait` mints + exits. */
  wait: boolean
  /** Render the QR in the terminal (default true). `--no-qr` prints the link only. */
  qr: boolean
}

/**
 * Act as the *sharer* in the QR contact handshake: build a fresh
 * inline packet, print its `…zk.money/connect#<packet>` link, render a scannable
 * QR in the terminal, and (unless `--no-wait`) listen for the scanner's XMTP
 * connect-back — exactly what the mobile generate-side does. This lets you test
 * the phone's *scanner* path (scan → add contact → connect back) with no second
 * device.
 */
export async function runHandshakeGenerate(opts: HandshakeGenerateOptions): Promise<void> {
  const identity = await loadExistingIdentity({
    tag: opts.tag,
    network: opts.config.network,
    home: opts.config.home,
  })

  // Create the XMTP client BEFORE minting so the bot's inbox exists and is
  // messageable on this env — the scanner checks reachability before sending the
  // connect-back, and we need a live stream to catch it.
  log.info("creating XMTP client", { env: opts.config.xmtpEnv, dbPath: identity.dbPath })
  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })

  const xmtpHandle = identity.persisted.xmtpAddress as Address
  const l2Address = identity.persisted.l2Address
  if (!l2Address) {
    throw new Error(
      `Identity for tag "${identity.persisted.tag}" is missing l2Address. ` +
        `Run register before generating a handshake QR.`,
    )
  }
  const uuid = uuidv4()

  const packet: HandshakeInlinePacket = {
    version: `${CONNECT_FORMAT_VERSION}:${opts.config.network}`,
    kind: "handshake",
    xmtpHandle,
    l2Address,
    uuid,
    time: Date.now(),
    tag: identity.persisted.tag,
  }

  const link = buildHandshakeLink(HANDSHAKE_LINK_BASE_URL, encodeInline(packet))

  log.info("handshake packet minted", {
    uuid,
    xmtpHandle,
    l2Address,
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
    log.info("minted; not waiting for connect-back (--no-wait). The link is self-contained.", {
      uuid,
    })
    return
  }

  log.info("waiting for connect-back — scan the QR with the app (Ctrl-C to stop)", { uuid })

  let settled = false

  await new Promise<void>((resolve) => {
    let dispose: (() => Promise<void>) | undefined

    const finish = async (reason: string): Promise<void> => {
      if (settled) return
      settled = true
      log.info("shutting down handshake-generate", { reason })
      if (dispose) await dispose().catch(() => {})
      resolve()
    }

    streamAllMessages(client, {
      onConnectBack: (m) => {
        if (m.content.uuid !== uuid) {
          log.debug("connect-back for a different uuid (ignored)", { got: m.content.uuid })
          return
        }
        log.raw({
          kind: "connect-back-received",
          senderInboxId: m.senderInboxId,
          uuid: m.content.uuid,
          version: m.content.version,
          sentAt: m.sentAt.toISOString(),
        })
        // Serverless: nothing to revoke — the mutual-add is complete. Shut down.
        log.info("connect-back received — handshake complete", { uuid })
        void finish("connect-back-received")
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
