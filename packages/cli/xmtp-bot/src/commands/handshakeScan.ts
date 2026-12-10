import { CONNECT_BACK_VERSION } from "@obsidion/sdk"
import { createContacts } from "@obsidion/front-core/headless"

import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadExistingIdentity } from "../identity.ts"
import { createXmtpClient, sendConnectBack } from "../xmtp.ts"
import { saveScannedContact } from "../contacts.ts"
import { botStorage } from "../pipeline/fileStorage.ts"
import { makeResolveTag } from "../pipeline/mount.ts"

export interface HandshakeScanOptions {
  tag: string
  config: ResolvedConfig
  /** The `…zk.money/connect#<packet>` link shown by the app. */
  link: string
}

/**
 * Act as the *scanner* in the QR contact handshake: decode a handshake link (locally — no
 * server), check its tag in the Registry, save the sharer, then send the connect-back over XMTP to
 * the sharer's handle, as the wallet's scanner does. The wallet mints no handshake links, so the
 * sharer is another bot's `handshake-generate`.
 */
export async function runHandshakeScan(opts: HandshakeScanOptions): Promise<void> {
  const identity = await loadExistingIdentity({
    tag: opts.tag,
    network: opts.config.network,
    home: opts.config.home,
  })

  // Save the peer before the connect-back: the packet is the only channel that ever hands the
  // bot the sharer's tag and L2 address.
  const storage = botStorage(opts.config, opts.tag)
  const payload = await saveScannedContact({
    link: opts.link,
    contacts: createContacts({ db: storage.db, now: Date.now }),
    storage,
    resolveTag: makeResolveTag(opts.config),
    ownXmtpAddress: identity.persisted.xmtpAddress,
  })
  if (!payload) {
    log.warn("self-scan — this connect was minted by this bot; not sending a connect-back", {
      xmtpHandle: identity.persisted.xmtpAddress,
    })
    return
  }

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
