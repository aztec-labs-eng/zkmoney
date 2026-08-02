import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadOrCreateIdentity } from "../identity.ts"
import { getOrCreateWallet } from "../aztec.ts"
import { formatUnits } from "viem"

export interface BalanceOptions {
  tag: string
  config: ResolvedConfig
}

export async function runBalance(opts: BalanceOptions): Promise<void> {
  const identity = await loadOrCreateIdentity({
    tag: opts.tag,
    network: opts.config.network,
    fresh: false,
    home: opts.config.home,
  })

  const wallet = await getOrCreateWallet({
    identity,
    nodeUrl: opts.config.aztecNodeUrl,
    network: opts.config.network,
    addressRegistryUrl: opts.config.addressRegistryUrl,
    l1RpcUrl: opts.config.l1RpcUrl,
    oxideManifestUrl: opts.config.oxideManifestUrl,
    oxideManifestVersion: opts.config.oxideManifestVersion,
  })

  const atomic = await wallet.getBalance()
  const human = formatUnits(atomic, wallet.tokenDecimals)
  log.info("balance", {
    tag: identity.persisted.tag,
    l2Address: wallet.l2Address,
    token: wallet.tokenSymbol,
    tokenAddress: wallet.defaultTokenAddress,
    atomic: atomic.toString(),
    human,
  })
}
