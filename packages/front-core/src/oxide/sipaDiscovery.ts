/** Registers resolver senders and the Broadcaster so a PXE can discover SIPA notifications. */

import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import type { Address, PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  ensureContractRegisteredInPXE,
  fetchHistoricalSipaResolverOperators,
  getBroadcasterArtifact,
  selectManifestResolverOperator,
  type ManifestResolverOperator,
  type SipaResolverOperatorRecord,
} from "@obsidion/sdk"
import { WalletError } from "../engine/errors"
import { deploymentScanRange } from "./deploymentScanRange"
import type { DeploymentScans } from "./resolverOperatorRecords"

/** The narrow PXE surface the setup drives. */
export interface SipaDiscoveryPxe {
  registerTaggingSecretSource(source: {
    kind: "address-derived"
    sender: AztecAddress
  }): Promise<unknown>
  registerContractClass(artifact: ContractArtifact): Promise<unknown>
  registerContract(contract: ContractInstanceWithAddress): Promise<unknown>
  getContractInstance?(address: AztecAddress): Promise<unknown>
  getContractArtifact?(classId: unknown): Promise<unknown>
}

/** The narrow node surface the setup drives. */
export interface SipaDiscoveryNode {
  getContract(address: AztecAddress): Promise<ContractInstanceWithAddress | undefined>
}

export interface SipaDiscoverySetup {
  /** The selected resolver-operator record (l2Address = the registered sender). */
  resolver: SipaResolverOperatorRecord
  /** The registered Broadcaster address (= the manifest `l2Broadcaster`). */
  broadcaster: AztecAddress
}

/**
 * Wire SIPA event discovery into the PXE against the resolved oxide env tuple.
 * Idempotent: `registerTaggingSecretSource` / `registerContract` are PXE upserts, so
 * re-running on a later boot is safe.
 */
export async function setupSipaDiscovery(deps: {
  pxe: SipaDiscoveryPxe
  node: SipaDiscoveryNode
  scans: DeploymentScans
  publicClient: PublicClient
  tuple: OxideEnvTuple
  /** Recovers all historical senders for the tuple's deployment. */
  historical?: boolean
  /**
   * The ClaimFPC that sponsors this wallet's own broadcasts. Sponsored calls run with the FPC as
   * `msg_sender`, so the events they emit are tagged with it — a PXE that did not emit them locally
   * discovers them only once the FPC is a registered sender.
   */
  artifactFor?: (address: AztecAddress) => Promise<ContractArtifact>
  sponsorFpc?: AztecAddress
  /**
   * Upper bound for a historical scan. A caller running several scans over one deployment passes
   * the head it bounded the others by, so one pass reports against one tip; absent, the head is
   * read here.
   */
  scanHead?: bigint
}): Promise<SipaDiscoverySetup> {
  const { pxe, node, publicClient, tuple } = deps
  const { accountMetadataRegistry, portal, l2Broadcaster } = tuple
  if (!accountMetadataRegistry || !portal || !l2Broadcaster) {
    throw new WalletError(
      "config.invalid",
      "oxide manifest lacks the SIPA surface " +
        "(accountMetadataRegistry / portal / l2Broadcaster) — " +
        "SIPA discovery requires a dev.json-shaped deployment",
    )
  }

  if (!tuple.forwardingTable)
    throw new WalletError(
      "config.invalid",
      `oxide manifest entry ${tuple.version} lacks forwardingTable`,
    )
  const manifest = {
    forwardingTable: tuple.forwardingTable,
    resolverOperator: tuple.resolverOperator,
    resolverGatewayUrl: tuple.resolverGatewayUrl,
  }
  const records = deps.historical
    ? await fetchHistoricalSipaResolverOperators(
        publicClient,
        accountMetadataRegistry as Address,
        await deploymentScanRange(publicClient, tuple, deps.scanHead),
        manifest,
      )
    : [
        manifestOperator(
          await deps.scans.operatorRecords(accountMetadataRegistry as Address, tuple).read(),
          manifest,
        ),
      ]
  const resolver = records[records.length - 1]!
  for (const record of records)
    await registerSender(pxe, AztecAddress.fromStringUnsafe(record.l2Address))
  if (deps.sponsorFpc) await registerSender(pxe, deps.sponsorFpc)

  const broadcaster = AztecAddress.fromStringUnsafe(l2Broadcaster)
  await ensureContractRegisteredInPXE(pxe, node, broadcaster, () =>
    deps.artifactFor ? deps.artifactFor(broadcaster) : getBroadcasterArtifact(),
  )

  return { resolver, broadcaster }
}

/**
 * The operator serving the manifest. A deployment that replaces its SIPA set moves the operator's
 * record to the new table and publishes the manifest one after the other, in either order, and
 * discovery must not stop in between: while the record of the operator the manifest names is on
 * another table, that record is the one. The owner is the manifest's, so no squatter can pose as it.
 */
function manifestOperator(
  records: readonly SipaResolverOperatorRecord[],
  manifest: ManifestResolverOperator,
): SipaResolverOperatorRecord {
  const { resolverOperator, forwardingTable } = manifest
  const named =
    resolverOperator &&
    records.find((record) => record.owner.toLowerCase() === resolverOperator.toLowerCase())
  return named && named.forwardingTable.toLowerCase() !== forwardingTable.toLowerCase()
    ? named
    : selectManifestResolverOperator(records, manifest)
}

async function registerSender(pxe: SipaDiscoveryPxe, sender: AztecAddress): Promise<void> {
  await pxe.registerTaggingSecretSource({ kind: "address-derived", sender })
}
