/** The page's one portal capacity registry, and the bucket new deposits fund. */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { PublicClient } from "viem"
import { bridgeByToken, bridgeUnderlying } from "@obsidion/core/oxide"
import { Network, readPortalCapacity, type ObsidionWallet } from "@obsidion/sdk"
import { WalletError } from "../engine/errors"
import type { QueryFactory } from "../engine/query"
import { valueOf, type Service } from "../engine/service"
import type { ChainFacts } from "./chainFacts"
import { nodeCapacityReference } from "./portalCapacityReference"
import {
  createPortalCapacityRegistry,
  portalCapacityKey,
  type PortalCapacityKey,
  type PortalCapacityRegistry,
} from "./portalCapacityStore"

/** What the page's capacity registry reads through. */
export interface CapacityRegistryDeps {
  network: Network
  /** The L1 client the portals are read through. */
  client: () => PublicClient
  /** The page's wallet: once booted, its node bounds the reads. */
  wallet: Service<ObsidionWallet>
  /** A node built like the app's, for the reads before boot. */
  preBootNode: () => AztecNode
  query: QueryFactory
}

/** Before boot (request landing, registration terms), its node is one built like the app's. */
export function capacityRegistry({
  network,
  client,
  wallet,
  preBootNode,
  query,
}: CapacityRegistryDeps): PortalCapacityRegistry {
  let l1: PublicClient | undefined
  let node: AztecNode | undefined
  return createPortalCapacityRegistry({
    // The key's chain id goes to the reader, so a key for another chain fails closed on this client.
    read: (key) => readPortalCapacity((l1 ??= client()), key),
    // The booted node's synced L1 time bounds a lagging capacity RPC even with a slow device clock.
    reference: nodeCapacityReference(() => valueOf(wallet)?.node ?? (node ??= preBootNode())),
    // The sandbox L1 mines on demand, so its head can be old or unchanged while still current.
    policy: network === Network.SANDBOX ? { maxHeadAgeMs: Infinity } : undefined,
    query,
  })
}

/**
 * The bucket new deposits fund: the portal of `rowToken`'s row, or the pinned bridge's when no row is named. A row
 * the pinned deployment has no bridge for throws.
 */
export async function activeCapacityKey(
  { chain }: { chain: Pick<ChainFacts, "oxideTuple" | "oxideDeployment"> },
  rowToken?: string,
): Promise<PortalCapacityKey> {
  if (!rowToken) {
    const tuple = await chain.oxideTuple.read()
    return portalCapacityKey({ ...tuple, token: bridgeUnderlying(tuple) })
  }
  const bridge = bridgeByToken((await chain.oxideDeployment.read()).deployment, rowToken)
  if (!bridge) {
    throw new WalletError("config.invalid", `The pinned deployment has no bridge for ${rowToken}`)
  }
  return portalCapacityKey({ ...bridge.tuple, token: bridge.underlying })
}
