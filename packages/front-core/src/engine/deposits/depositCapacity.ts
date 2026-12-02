/**
 * The page's portal capacity: its one registry, the store each bucket takes from it, the bucket new
 * funding takes, and the observer that reads each pending deposit against its own bucket. Every
 * screen that shows or checks deposit capacity takes its store here, so each bucket has one poll and
 * one observation.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { PublicClient } from "viem"
import { bridgeByToken, bridgeUnderlying } from "@obsidion/core/oxide"
import { readPortalCapacity, type ObsidionWallet } from "@obsidion/sdk"
import type { ChainFacts } from "../../oxide/chainFacts"
import type { ChainReads } from "../../oxide/chainReads"
import { nodeCapacityReference } from "../../oxide/portalCapacityReference"
import {
  createPortalCapacityRegistry,
  portalCapacityKey,
  type PortalCapacityKey,
  type PortalCapacityRegistry,
  type PortalCapacityStore,
} from "../../oxide/portalCapacityStore"
import {
  createSipaProcessingObserver,
  type SipaProcessingObserver,
} from "../../oxide/sipaProcessingObserver"
import type { PageChainConfig } from "../page/pageChain"
import type { QueryFactory } from "../runtime/query"
import { valueOf, type Service } from "../runtime/service"
import type { ReadonlyStore } from "../store/store"
import type { RecordSet } from "../store/persistentStore"
import type { SipaDeposit } from "./sipaDeposits"
import { WalletError } from "../errors"

/**
 * The page's one capacity registry. Before boot (request landing, registration terms), its node is
 * `preBootNode`'s, one built like the app's. `sandbox`: the page runs on the sandbox L1.
 */
export function depositCapacityRegistry(
  {
    l1Client,
    preBootNode,
    sandbox,
    now,
  }: {
    l1Client: () => PublicClient
    preBootNode: () => AztecNode
    sandbox: boolean
    now: () => number
  },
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
    now,
    query,
  })
}

/**
 * The shared store for one capacity bucket. Pass the portal a deposit was made to (it may differ from the active
 * deployment), or `await activeCapacityKey()` for new funding. Throws on a malformed key.
 */
export function depositCapacityStore(
  { capacity }: { capacity: PortalCapacityRegistry },
  key: PortalCapacityKey,
): PortalCapacityStore {
  return capacity.store(key)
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
  if (!bridge)
    throw new WalletError("config.invalid", `The pinned deployment has no bridge for ${rowToken}`)
  return portalCapacityKey({ ...bridge.tuple, token: bridge.underlying })
}

/** The page's pending-deposit processing observer: each funded, unswept deposit is read against its own portal. */
export function depositProcessingObserver(
  page: {
    config: Pick<PageChainConfig, "l1ChainId">
    chain: Pick<ChainReads, "sipaPortalTerms">
    capacity: PortalCapacityRegistry
    now: () => number
    seconds: ReadonlyStore<number>
  },
  deposits: ReadonlyStore<RecordSet<SipaDeposit>>,
): SipaProcessingObserver {
  return createSipaProcessingObserver({
    deposits,
    capacity: (key) => depositCapacityStore(page, key),
    terms: (route, token) => page.chain.sipaPortalTerms(route, token),
    l1ChainId: page.config.l1ChainId,
    now: page.now,
    seconds: page.seconds,
  })
}
