/**
 * The web wallet's one portal capacity registry. Every screen that shows or checks deposit capacity (connected
 * funding, addresses, pending deposits) takes its store from here, so each bucket has one poll and one observation.
 * The UI capture server replaces this module to drive capacity states without a chain.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { createNode, Network, readPortalCapacity } from "@obsidion/sdk"
import {
  browserVisibility,
  createPortalCapacityRegistry,
  getActiveGenerationNode,
  nodeCapacityReference,
  portalCapacityKey,
  type PortalCapacityKey,
  type PortalCapacityRegistry,
  type PortalCapacityStore,
  readyValue,
} from "@obsidion/front-core"
import type { WebWalletConfig } from "../../config/env"
import { bridgeByToken, bridgeUnderlying } from "@obsidion/core/oxide"
import { l1PublicClient } from "../../config/oxideTuple"
import type { PageFacts } from "../../session/pageChain"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
let registry: PortalCapacityRegistry | undefined
/** Before boot (request landing, registration terms): a client built like the app's, with its API key. */
// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
let preBootNode: AztecNode | undefined

function capacityRegistry(config: WebWalletConfig): PortalCapacityRegistry {
  if (!registry) {
    const client = l1PublicClient(config)
    registry = createPortalCapacityRegistry({
      // The key's chain id goes to the reader, so a key for another chain fails closed on this client.
      read: (key) => readPortalCapacity(client, key),
      // The booted node's synced L1 time bounds a lagging capacity RPC even with a slow device clock.
      reference: nodeCapacityReference(
        () =>
          // eslint-disable-next-line local/page-singleton -- ZKM-1778
          getActiveGenerationNode() ??
          (preBootNode ??= createNode(config.nodeUrl, config.nodeApiKey)),
      ),
      // The sandbox L1 mines on demand, so its head can be old or unchanged while still current.
      policy: config.network === Network.SANDBOX ? { maxHeadAgeMs: Infinity } : undefined,
      visibility: browserVisibility(),
    })
  }
  return registry
}

/**
 * The shared store for one capacity bucket. Pass the portal a deposit was made to (it may differ from the active
 * deployment), or `await activeCapacityKey()` for new funding. Throws on a malformed key.
 */
export function depositCapacityStore(
  { config }: Pick<PageFacts, "config">,
  key: PortalCapacityKey,
): PortalCapacityStore {
  return capacityRegistry(config).store(key)
}

/**
 * The bucket new deposits fund: the portal of `rowToken`'s row, or the pinned bridge's when no row is named. A row
 * the pinned deployment has no bridge for throws.
 */
export async function activeCapacityKey(
  { chain }: PageFacts,
  rowToken?: string,
): Promise<PortalCapacityKey> {
  if (!rowToken) {
    const tuple = await readyValue(chain.oxideTuple)
    return portalCapacityKey({ ...tuple, token: bridgeUnderlying(tuple) })
  }
  const bridge = bridgeByToken((await readyValue(chain.oxideDeployment)).deployment, rowToken)
  if (!bridge) throw new Error(`The pinned deployment has no bridge for ${rowToken}`)
  return portalCapacityKey({ ...bridge.tuple, token: bridge.underlying })
}
