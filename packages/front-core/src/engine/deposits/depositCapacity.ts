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
    read: (key) => readPortalCapacity((client ??= l1Client()), key),
    reference: nodeCapacityReference(() => valueOf(wallet)?.node ?? (node ??= preBootNode())),
    policy: sandbox ? { maxHeadAgeMs: Infinity } : undefined,
    now,
    query,
  })
}

export function depositCapacityStore(
  { capacity }: { capacity: PortalCapacityRegistry },
  key: PortalCapacityKey,
): PortalCapacityStore {
  return capacity.store(key)
}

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
