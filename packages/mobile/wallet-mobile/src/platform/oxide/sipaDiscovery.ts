/**
 * SIPA discovery setup — the one-time PXE wiring that lets this phone discover
 * resolver-published SIPA deposit notes. The Labs resolver broadcasts a
 * `SIPANote` from its L2 account, and the PXE only decodes notes from
 * registered senders, for contracts whose artifact it holds. So:
 *
 *   1. read the resolver records off the L1 `Registry` (sdk reads) and pick
 *      the one matching the live manifest pool + fee store,
 *   2. `pxe.registerSender(resolver.l2Address)` — the broadcast account,
 *   3. `pxe.registerContract(Publisher)` — instance from the node at the
 *      manifest's `l2SipaBroadcaster`, artifact bundled via
 *      `@obsidion/contracts` (class-id parity pinned by the drift sentinel
 *      test there).
 *
 * Pure over injected collaborators (narrow PXE/node surfaces, viem client) so
 * the sequence is testable without a PXE or RPC.
 */

import { AztecAddress } from "@aztec/aztec.js/addresses"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import type { PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
// getSipaBroadcasterArtifact comes through the sdk barrel (which re-exports
// @obsidion/contracts) — the contracts package itself is not tsc-resolvable
// in wallet-mobile; Metro and tsc both resolve the sdk wrapper.
import {
  fetchSipaResolverRecords,
  getSipaBroadcasterArtifact,
  selectManifestSipaResolver,
  type SipaResolverRecord,
} from "@obsidion/sdk"

import { RESOLVER_SELECTION_POLICY } from "./oxideRegistrationDeps"

/** The narrow PXE surface the setup drives. */
export interface SipaDiscoveryPxe {
  registerSender(sender: AztecAddress): Promise<unknown>
  registerContract(contract: {
    instance: ContractInstanceWithAddress
    artifact: ContractArtifact
  }): Promise<unknown>
}

/** The narrow node surface the setup drives. */
export interface SipaDiscoveryNode {
  getContract(address: AztecAddress): Promise<ContractInstanceWithAddress | undefined>
}

export interface SipaDiscoverySetup {
  /** The selected resolver record (l2Address = the registered sender). */
  resolver: SipaResolverRecord
  /** The registered Publisher address (= the manifest `l2SipaBroadcaster`). */
  broadcaster: AztecAddress
}

/**
 * Wire SIPA note discovery into the PXE against the resolved oxide env tuple.
 * Idempotent: `registerSender` / `registerContract` are PXE upserts, so
 * re-running on a later boot is safe.
 */
export async function setupSipaDiscovery(deps: {
  pxe: SipaDiscoveryPxe
  node: SipaDiscoveryNode
  publicClient: PublicClient
  tuple: OxideEnvTuple
}): Promise<SipaDiscoverySetup> {
  const { pxe, node, publicClient, tuple } = deps
  const { registry, pool, depositFeeStore, l2SipaBroadcaster } = tuple
  if (!registry || !pool || !depositFeeStore || !l2SipaBroadcaster) {
    throw new Error(
      "oxide manifest lacks the SIPA surface (registry / pool / depositFeeStore / l2SipaBroadcaster) — " +
        "SIPA discovery requires a dev.json-shaped deployment",
    )
  }

  // sdk's reads are typed against @aztec/viem; the app's plain-viem client is
  // runtime-identical but nominally distinct to tsc — bridge at the call boundary.
  const records = await fetchSipaResolverRecords(
    publicClient as unknown as Parameters<typeof fetchSipaResolverRecords>[0],
    registry as Parameters<typeof fetchSipaResolverRecords>[1],
  )
  // resolverSignup is permissionless, so match the gateway URL too and apply the
  // shared per-network anti-squatter policy — a squatter can copy every record
  // field except the owner key (testnet prefers the known operator; mainnet
  // fails closed on ambiguity).
  const resolver = selectManifestSipaResolver(records, {
    pool,
    depositFeeStore,
    resolverGatewayUrl: tuple.resolverGatewayUrl,
    ...RESOLVER_SELECTION_POLICY,
  })
  await pxe.registerSender(AztecAddress.fromString(resolver.l2Address))

  const broadcaster = AztecAddress.fromString(l2SipaBroadcaster)
  const instance = await node.getContract(broadcaster)
  if (!instance) {
    throw new Error(`SIPABroadcaster instance not found at ${l2SipaBroadcaster}`)
  }
  await pxe.registerContract({ instance, artifact: getSipaBroadcasterArtifact() })

  return { resolver, broadcaster }
}
