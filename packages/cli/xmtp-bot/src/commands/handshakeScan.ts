import { CONNECT_BACK_VERSION } from "@obsidion/sdk"
import { createContacts } from "@obsidion/front-core/dist/engine/contacts.js"

import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadExistingIdentity } from "../identity.ts"
import { createXmtpClient, sendConnectBack } from "../xmtp.ts"
import { persistScannedContact } from "../contacts.ts"
import { botStorage } from "../pipeline/fileStorage.ts"
import {
  decodeInline,
  isSupportedConnectVersion,
  parseConnectLink,
  type HandshakeInlinePacket,
} from "../handshake.ts"

export interface HandshakeScanOptions {
  tag: string
  config: ResolvedConfig
  /** The `…zk.money/connect#<packet>` link shown by the app. */
  link: string
}

/**
 * Act as the *scanner* in the QR contact handshake: decode a handshake link (locally — no
 * server), then send the connect-back over XMTP to the sharer's handle, as the wallet's scanner
 * does. The wallet mints no handshake links, so the sharer is another bot's `handshake-generate`.
 */
export async function runHandshakeScan(opts: HandshakeScanOptions): Promise<void> {
  const encoded = parseConnectLink(opts.link)
  if (!encoded) {
    throw new Error(
      `Not a handshake link: "${opts.link}". Expected <host>.zk.money/connect#<packet>`,
    )
  }

  const identity = await loadExistingIdentity({
    tag: opts.tag,
    network: opts.config.network,
    home: opts.config.home,
  })

  let payload: HandshakeInlinePacket
  try {
    payload = decodeInline(encoded)
  } catch (err) {
    // Fail-closed: a malformed / tampered packet (or unknown format/chain/kind).
    throw new Error(
      `Failed to decode handshake packet (invalid / tampered). ` +
        `${err instanceof Error ? err.message : String(err)}`,
    )
  }

  log.raw({
    kind: "connect-resolved",
    tag: payload.tag ?? null,
    version: payload.version,
    xmtpHandle: payload.xmtpHandle,
    uuid: payload.uuid,
    l2Address: payload.l2Address ?? null,
    time: payload.time ?? null,
  })

  if (!isSupportedConnectVersion(payload.version)) {
    throw new Error(`Unsupported connect version "${payload.version}" — refusing to connect back.`)
  }

  // Self-scan guard: scanning the bot's own connect would connect back to itself.
  if (payload.xmtpHandle.toLowerCase() === identity.persisted.xmtpAddress.toLowerCase()) {
    log.warn("self-scan — this connect was minted by this bot; not sending a connect-back", {
      xmtpHandle: payload.xmtpHandle,
    })
    return
  }

  // Persist the peer before the connect-back: the packet is the only channel that ever hands the
  // bot the sharer's tag and L2 address.
  const storage = botStorage(opts.config, opts.tag)
  await persistScannedContact(createContacts({ db: storage.db, now: Date.now }), storage, payload)

  log.info("creating XMTP client", { env: opts.config.xmtpEnv, dbPath: identity.dbPath })
  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })

  try {
    const messageId = await sendConnectBack(client, payload.xmtpHandle, {
      version: CONNECT_BACK_VERSION,
      uuid: payload.uuid,
      tag: opts.tag,
    })
    log.info("connect-back sent", {
      to: payload.xmtpHandle,
      uuid: payload.uuid,
      messageId,
      inboxId: client.inboxId,
    })
  } catch (err) {
    throw new Error(
      `Failed to send connect-back to ${payload.xmtpHandle}. ` +
        `The sharer may not be reachable on XMTP env "${opts.config.xmtpEnv}". ` +
        `${err instanceof Error ? err.message : String(err)}`,
    )
  }
}
