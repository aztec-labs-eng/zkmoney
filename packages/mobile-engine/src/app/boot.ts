import { createLogger } from "@aztec-labs/foundation/log"
import { resolveWalletProfile } from "@obsidion/config-client"
import { l1ChainIdForNetwork } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import { createNode, ObsidionWallet } from "@obsidion/sdk"
import { openPxeStore } from "../platform/pxeStore"
import { parseNetwork, type EngineConfig } from "./config"
import type { BootedWallet } from "./engine"

/** The wallet's PXE over the node the config profile names, proving with bb.js in the page. */
export async function bootWallet(config: EngineConfig): Promise<BootedWallet> {
  const network = parseNetwork(config.network)
  const profile = await resolveWalletProfile({
    profileUrl: config.profileUrl,
    expectedProfileId: config.expectedProfileId,
    network,
  })
  const node = createNode(profile.nodeUrl, config.nodeApiKey)
  const rollupAddress = (await node.getNodeInfo()).l1ContractAddresses.rollupAddress.toString()
  const { store, kind } = await openPxeStore(rollupAddress)
  try {
    const wallet = await ObsidionWallet.create(
      node,
      { proverEnabled: true, l1ChainId: l1ChainIdForNetwork(network) },
      {
        loggers: { pxe: createLogger("pxe"), prover: createLogger("pxe:prover") },
        store,
      },
    )
    return {
      store: kind,
      rollupAddress,
      blockNumber: () => node.getBlockNumber(),
      stop: () => wallet.pxe.stop(),
    }
  } catch (e) {
    // The store holds its files until it closes, and the next try opens them again.
    await bestEffort("unknown", store.close())
    throw e
  }
}
