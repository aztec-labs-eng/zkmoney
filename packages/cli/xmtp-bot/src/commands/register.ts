import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadOrCreateIdentity, updatePersistedIdentity } from "../identity.ts"
import { createXmtpClient } from "../xmtp.ts"
import { registerTag } from "../ens.ts"
import { getOrCreateWallet } from "../aztec.ts"

export interface RegisterOptions {
  tag: string
  fresh: boolean
  config: ResolvedConfig
}

/**
 * End-to-end registration for the CLI counterparty. ens-gateway is now the
 * single identity service (XMTP identity consolidation plan, Unit 2) and
 * requires `xmtpAddress` + `xmtpInboxId` in the register-tag body, so the
 * XMTP client must bootstrap before we sign the Schnorr preimage.
 */
export async function runRegister(opts: RegisterOptions): Promise<void> {
  const identity = await loadOrCreateIdentity({
    tag: opts.tag,
    network: opts.config.network,
    fresh: opts.fresh,
    home: opts.config.home,
  })
  log.info("identity ready", {
    tag: identity.persisted.tag,
    xmtpAddress: identity.persisted.xmtpAddress,
    file: identity.identityFilePath,
  })

  // 1. Bootstrap the Aztec wallet so we have an L2 address for the tag binding.
  log.info("bootstrapping Aztec wallet", { nodeUrl: opts.config.aztecNodeUrl })
  const wallet = await getOrCreateWallet({
    identity,
    nodeUrl: opts.config.aztecNodeUrl,
    network: opts.config.network,
    addressRegistryUrl: opts.config.addressRegistryUrl,
  })

  // 2. XMTP client bootstrap — get the inbox id before registering. ens-gateway
  // now requires both xmtpAddress (from the signer bundle) and xmtpInboxId.
  log.info("creating XMTP client", { env: opts.config.xmtpEnv, dbPath: identity.dbPath })
  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })
  log.info("XMTP client ready", { inboxId: client.inboxId })
  updatePersistedIdentity(identity, { xmtpInboxId: client.inboxId })

  // 3. Single registration call — includes xmtpAddress + xmtpInboxId in the body
  // and the Schnorr signature over the extended preimage.
  log.info("registering tag with ens-gateway", { url: opts.config.ensGatewayUrl })
  const ensResult = await registerTag({
    identity,
    l2Address: wallet.l2Address,
    rollupId: opts.config.rollupId,
    gatewayUrl: opts.config.ensGatewayUrl,
  })
  log.info("ens-gateway registration ok", { status: ensResult.status })

  updatePersistedIdentity(identity, { lastRegistered: new Date().toISOString() })
  log.info("register complete", {
    tag: identity.persisted.tag,
    l2Address: wallet.l2Address,
    xmtpAddress: identity.persisted.xmtpAddress,
    inboxId: client.inboxId,
  })
}
