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

export interface SipaDiscoveryNode {
  getContract(address: AztecAddress): Promise<ContractInstanceWithAddress | undefined>
}

export interface SipaDiscoverySetup {
  resolver: SipaResolverOperatorRecord
  broadcaster: AztecAddress
}

export async function setupSipaDiscovery(deps: {
  pxe: SipaDiscoveryPxe
  node: SipaDiscoveryNode
  scans: DeploymentScans
  publicClient: PublicClient
  tuple: OxideEnvTuple
  historical?: boolean
  artifactFor?: (address: AztecAddress) => Promise<ContractArtifact>
  sponsorFpc?: AztecAddress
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
