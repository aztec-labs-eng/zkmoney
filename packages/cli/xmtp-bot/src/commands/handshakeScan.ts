import { HandshakeConnectService, CONNECT_BACK_VERSION, type HandshakeConnectPayload } from "@obsidion/sdk"

import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadExistingIdentity } from "../identity.ts"
import { createXmtpClient, sendConnectBack } from "../xmtp.ts"
import { parseConnectLink, isSupportedConnectVersion } from "../handshake.ts"

export interface HandshakeScanOptions {
  tag: string
  config: ResolvedConfig
  /** The `…zk.money/connect#<handle>.<key>` link shown by the app. */
  link: string
}

/**
 * Act as the *scanner* in the QR contact handshake: resolve + decrypt a link the
 * app generated, then send the connect-back over XMTP to the sharer's handle —
 * exactly what the mobile scanner does. This lets you test the phone's
 * *generate* path + `ConnectBackReceiver` (the phone should add this bot as a
 * contact and revoke its connect) with no second device.
 *
 * Get the link off the phone from the app's debug logs (it logs the minted
 * `buildConnectLink` output), or by decoding the on-screen QR with any reader.
 */
export async function runHandshakeScan(opts: HandshakeScanOptions): Promise<void> {
  const connect = parseConnectLink(opts.link)
  if (!connect) {
    throw new Error(
      `Not a handshake link: "${opts.link}". Expected {name}.zk.money/connect#<handle>.<key>`,
    )
  }

  const identity = await loadExistingIdentity({
    tag: opts.tag,
    network: opts.config.network,
    home: opts.config.home,
  })

  const service = new HandshakeConnectService({
    paylinkStorageUrl: opts.config.paylinkStorageUrl || undefined,
  })

  let payload: HandshakeConnectPayload
  try {
    payload = await service.resolve(connect.handle, connect.key)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (/\b404\b/.test(message) || /not found/i.test(message)) {
      throw new Error(`Connect not found — already redeemed (single-use) or expired. ${message}`)
    }
    // MAC / decrypt / wrong-key / malformed-JSON all surface opaquely.
    throw new Error(`Failed to resolve connect (integrity/decrypt failure). ${message}`)
  }

  log.raw({
    kind: "connect-resolved",
    name: connect.name ?? null,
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

  log.info("creating XMTP client", { env: opts.config.xmtpEnv, dbPath: identity.dbPath })
  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })

  try {
    const messageId = await sendConnectBack(client, payload.xmtpHandle, {
      version: CONNECT_BACK_VERSION,
      uuid: payload.uuid,
    })
    log.info("connect-back sent — the sharer should add this bot and revoke its connect", {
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
