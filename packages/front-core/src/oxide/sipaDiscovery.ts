/**
 * SIPA discovery setup — the one-time PXE wiring that lets a device discover
 * resolver-published SIPA deposit notes. The Labs resolver broadcasts a
 * `SIPANote` from its L2 account, and the PXE only decodes notes from
 * registered senders, for contracts whose artifact it holds. So:
 *
 *   1. read the resolver records off the L1 `AccountMetadataRegistry` (sdk
 *      reads) and pick the one matching the live manifest pool + fee store,
 *   2. register the broadcast account as a discovery sender (v5:
 *      `registerTaggingSecretSource`; 4.3.0: `registerSender` — duck-typed),
 *   3. `pxe.registerContract(Publisher)` — instance from the node at the
 *      manifest's `l2SipaBroadcaster`. The live tuple registers the artifact
 *      bundled via `@obsidion/contracts` (class-id parity pinned by the drift
 *      sentinel test there); a retired tuple registers the class it declares,
 *      resolved by the caller into `broadcasterVersion`.
 *
 * Pure over injected collaborators (narrow PXE/node surfaces, viem client,
 * resolved tuple, network) so the sequence is testable without a PXE or RPC.
 * Shared by every wallet front end; the platform supplies the collaborators.
 */

import { AztecAddress } from "@aztec/aztec.js/addresses"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import type { PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  Network,
  fetchSipaResolverOperator,
  fetchSipaResolverOperators,
  registerVendoredInstance,
  resolverSelectionPolicy,
  selectManifestResolverOperator,
  type SipaResolverOperatorRecord,
  type SupportedContractVersion,
} from "@obsidion/sdk"
import { getGenerationSipaBroadcasterArtifact } from "./generationSipaBroadcasterArtifact"
import { canonicalGenerationStack } from "src/core"

/** The narrow PXE surface the setup drives. Registration shape is per-generation:
 * the 4.3.0 PXE takes the combined `{ instance, artifact }`, the v5 PXE splits
 * class and instance registration. */
export interface SipaDiscoveryPxe {
  /** 4.3.0 sender registration; the v5 PXE replaced it with registerTaggingSecretSource. */
  registerSender?(sender: AztecAddress): Promise<unknown>
  registerTaggingSecretSource?(source: {
    kind: "address-derived"
    sender: AztecAddress
  }): Promise<unknown>
  registerContractClass(artifact: ContractArtifact): Promise<unknown>
  registerContract(
    contract:
      | ContractInstanceWithAddress
      | { instance: ContractInstanceWithAddress; artifact: ContractArtifact },
  ): Promise<unknown>
}

/** The narrow node surface the setup drives. */
export interface SipaDiscoveryNode {
  getContract(address: AztecAddress): Promise<ContractInstanceWithAddress | undefined>
}

export interface SipaDiscoverySetup {
  /** The selected resolver-operator record (l2Address = the registered sender). */
  resolver: SipaResolverOperatorRecord
  /** The registered Publisher address (= the manifest `l2SipaBroadcaster`). */
  broadcaster: AztecAddress
}

/** The chain runs a different class than the deployment declares — unsupported, never retryable. */
export class BroadcasterClassMismatchError extends Error {
  constructor(
    public readonly address: string,
    public readonly declaredClassId: string,
    public readonly onChainClassId: string,
  ) {
    super(
      `SIPABroadcaster at ${address} runs class ${onChainClassId}, not the declared ${declaredClassId}`,
    )
    this.name = "BroadcasterClassMismatchError"
  }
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
  network: Network
  /**
   * Deployment whose resolver record to use when none matches `tuple` — a same-rollup roll
   * re-points the shared resolver at the new pool, but the sender identity discovery needs is
   * unchanged. Pass the live tuple when `tuple` is a retired one.
   */
  resolverFallbackTuple?: OxideEnvTuple
  /**
   * The broadcaster version the tuple declares, resolved by the caller. Registers that class's
   * artifact and refuses an instance running another class. Absent for the live tuple, which
   * registers this build's own artifact.
   */
  broadcasterVersion?: SupportedContractVersion
}): Promise<SipaDiscoverySetup> {
  const { pxe, node, publicClient, tuple, network } = deps
  const { accountMetadataRegistry, pool, l2SipaBroadcaster } = tuple
  if (!accountMetadataRegistry || !pool || !l2SipaBroadcaster) {
    throw new Error(
      "oxide manifest lacks the SIPA surface " +
        "(accountMetadataRegistry / pool / l2SipaBroadcaster) — " +
        "SIPA discovery requires a dev.json-shaped deployment",
    )
  }

  // sdk's reads are typed against @aztec/viem; a plain-viem client is
  // runtime-identical but nominally distinct to tsc — bridge at the call boundary.
  const l1 = publicClient as unknown as Parameters<typeof fetchSipaResolverOperators>[0]
  const asRegistry = (address: string) =>
    address as Parameters<typeof fetchSipaResolverOperators>[1]
  const records = await fetchSipaResolverOperators(l1, asRegistry(accountMetadataRegistry))
  // updateResolverOperator is permissionless, so match the gateway URL too and apply the
  // shared per-network anti-squatter policy — a squatter can copy every record
  // field except the owner key (testnet prefers the known operator; mainnet
  // fails closed on ambiguity).
  const select = (records: SipaResolverOperatorRecord[], t: OxideEnvTuple) =>
    selectManifestResolverOperator(records, {
      pool: t.pool!,
      resolverGatewayUrl: t.resolverGatewayUrl,
      ...resolverSelectionPolicy(network),
    })
  let resolver: SipaResolverOperatorRecord
  try {
    resolver = select(records, tuple)
  } catch (error) {
    const live = deps.resolverFallbackTuple
    if (!live?.accountMetadataRegistry) throw error
    // A retired registry may predate the pinned ABI's event signature, so its operator cannot be
    // enumerated there, and a shared registry re-pointed at the live pool no longer matches the
    // retired one. Pick the operator on the live registry and read that owner's record on the
    // retired registry: its l2Address is the sender that broadcast the retired notes.
    const sameRegistry =
      live.accountMetadataRegistry.toLowerCase() === accountMetadataRegistry.toLowerCase()
    const liveResolver = select(
      sameRegistry
        ? records
        : await fetchSipaResolverOperators(l1, asRegistry(live.accountMetadataRegistry)),
      live,
    )
    resolver = sameRegistry
      ? liveResolver
      : (await fetchSipaResolverOperator(
          l1,
          asRegistry(accountMetadataRegistry),
          liveResolver.owner,
        )) ?? liveResolver
  }
  // Duck-typed like registerContractInPXE: the v5 PXE registers senders via
  // registerTaggingSecretSource; the 4.3.0 PXE via registerSender.
  const resolverAddress = AztecAddress.fromStringUnsafe(resolver.l2Address)
  if (typeof pxe.registerTaggingSecretSource === "function") {
    await pxe.registerTaggingSecretSource({ kind: "address-derived", sender: resolverAddress })
  } else if (typeof pxe.registerSender === "function") {
    await pxe.registerSender(resolverAddress)
  } else {
    throw new Error(
      "SIPA discovery: PXE exposes neither registerTaggingSecretSource nor registerSender",
    )
  }

  const broadcaster = AztecAddress.fromStringUnsafe(l2SipaBroadcaster)
  if (deps.broadcasterVersion) {
    const registered = await registerVendoredInstance(
      { pxe: pxe as never, node },
      broadcaster,
      deps.broadcasterVersion,
    )
    if (!registered.ok) {
      if (registered.reason === "not-deployed") {
        throw new Error(`SIPABroadcaster instance not found at ${l2SipaBroadcaster}`)
      }
      throw new BroadcasterClassMismatchError(
        l2SipaBroadcaster,
        deps.broadcasterVersion.classId,
        registered.onChainClassId,
      )
    }
    return { resolver, broadcaster }
  }
  const instance = await node.getContract(broadcaster)
  if (!instance) {
    throw new Error(`SIPABroadcaster instance not found at ${l2SipaBroadcaster}`)
  }
  const artifact = await getGenerationSipaBroadcasterArtifact()
  if (canonicalGenerationStack() === "v4") {
    await pxe.registerContract({ instance, artifact })
  } else {
    await pxe.registerContractClass(artifact)
    await pxe.registerContract(instance)
  }

  return { resolver, broadcaster }
}
