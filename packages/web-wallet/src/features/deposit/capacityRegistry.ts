/** The page's one portal capacity registry (`capacityStore.ts` hands out its stores). */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { PublicClient } from "viem"
import { readPortalCapacity, type ObsidionWallet } from "@obsidion/sdk"
import {
  createPortalCapacityRegistry,
  nodeCapacityReference,
  type PortalCapacityRegistry,
  type QueryFactory,
  type Service,
  valueOf,
} from "@obsidion/front-core"

/**
 * Before boot (request landing, registration terms), its node is `preBootNode`'s, one built like the
 * app's. `sandbox`: the page runs on the sandbox L1.
 */
export function capacityRegistry(
  {
    l1Client,
    preBootNode,
    sandbox,
  }: { l1Client: () => PublicClient; preBootNode: () => AztecNode; sandbox: boolean },
  wallet: Service<ObsidionWallet>,
  query: QueryFactory,
): PortalCapacityRegistry {
  let client: PublicClient | undefined
  let node: AztecNode | undefined
  return createPortalCapacityRegistry({
    // The key's chain id goes to the reader, so a key for another chain fails closed on this client.
    read: (key) => readPortalCapacity((client ??= l1Client()), key),
    // The booted node's synced L1 time bounds a lagging capacity RPC even with a slow device clock.
    reference: nodeCapacityReference(() => valueOf(wallet)?.node ?? (node ??= preBootNode())),
    // The sandbox L1 mines on demand, so its head can be old or unchanged while still current.
    policy: sandbox ? { maxHeadAgeMs: Infinity } : undefined,
    query,
  })
}
