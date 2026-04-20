import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadOrCreateIdentity, updatePersistedIdentity } from "../identity.ts"
import { createXmtpClient } from "../xmtp.ts"
import { registerXmtpIdentity } from "../registry.ts"
import { registerTag } from "../ens.ts"
import { getOrCreateWallet } from "../aztec.ts"

export interface RegisterOptions {
  tag: string
  fresh: boolean
  config: ResolvedConfig
}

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

  // Bootstrap the Aztec wallet first — same path as the bridge-relayer. This
  // creates / re-uses the on-chain Schnorr admin account derived from the
  // CLI's secret and persists `l2Address` to the identity file.
  log.info("bootstrapping Aztec wallet", { nodeUrl: opts.config.aztecNodeUrl })
  const wallet = await getOrCreateWallet({
    identity,
    nodeUrl: opts.config.aztecNodeUrl,
    network: opts.config.network,
    addressRegistryUrl: opts.config.addressRegistryUrl,
  })

  // Register the tag with ens-gateway so the phone can resolve `<tag>` to the
  // CLI's L2 address for tag-to-tag transfers.
  log.info("registering tag with ens-gateway", { url: opts.config.ensGatewayUrl })
  const ensResult = await registerTag({
    identity,
    l2Address: wallet.l2Address,
    rollupId: opts.config.rollupId,
    gatewayUrl: opts.config.ensGatewayUrl,
  })
  log.info("ens-gateway registration ok", { status: ensResult.status })

  // XMTP inbox + xmtp-registry entry, so the phone can resolve `<tag>` to the
  // CLI's xmtpInboxId for sending DMs.
  log.info("creating XMTP client", { env: opts.config.xmtpEnv, dbPath: identity.dbPath })
  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })
  log.info("XMTP client ready", { inboxId: client.inboxId })
  updatePersistedIdentity(identity, { xmtpInboxId: client.inboxId })

  log.info("registering with xmtp-registry", { url: opts.config.xmtpRegistryUrl })
  const xmtpResult = await registerXmtpIdentity({
    identity,
    registryUrl: opts.config.xmtpRegistryUrl,
  })
  log.info("xmtp-registry registration ok", { status: xmtpResult.status, id: xmtpResult.id })

  updatePersistedIdentity(identity, { lastRegistered: new Date().toISOString() })
  log.info("register complete", {
    tag: identity.persisted.tag,
    l2Address: wallet.l2Address,
    xmtpAddress: identity.persisted.xmtpAddress,
    inboxId: client.inboxId,
  })
}
