/**
 * Which escrow compile a paylink was made against. Every escrow address is derived from an
 * artifact, so a claimer or refunder must pick the right version before deriving anything: the
 * link's declared interface id when it carries one, else the newest version whose derived escrow
 * is initialized on chain. Creation always uses this build's own compile.
 */
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import {
  type ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { computeSiloedPrivateInitializationNullifier } from "@aztec/stdlib/hash"
import type { PublicKeys } from "@aztec/stdlib/keys"
import { MerkleTreeId } from "@aztec/stdlib/trees"
import { type ContractFamily, CURRENT_INTERFACE_IDS } from "@obsidion/core/constants"
import {
  type ContractName,
  type ContractService,
  getVendoredArtifact,
  vendoredVersions,
} from "@obsidion/contracts"
import { classIdOf } from "../contractVersions.js"

export class UnsupportedPaylinkVersionError extends Error {
  constructor(public readonly paylinkType: string, public readonly interfaceId: string) {
    super(
      `update the app to open this link: ${paylinkType} interface ${interfaceId} is not supported`,
    )
    this.name = "UnsupportedPaylinkVersionError"
  }
}

/** The link's escrow generation exists but cannot do this: the operation needs a newer escrow. */
export class PaylinkOperationUnavailableError extends Error {
  constructor(public readonly operation: string, public readonly interfaceId: string) {
    super(`${operation} is not available on escrow interface ${interfaceId}`)
    this.name = "PaylinkOperationUnavailableError"
  }
}

export interface EscrowVersion {
  loadArtifact: () => Promise<ContractArtifact>
  classId: string
  interfaceId: string
}

export interface EscrowVersionDeps {
  contractService: Pick<ContractService, "getArtifactForContract">
  pxe: { getContractInstance(address: AztecAddress): Promise<unknown> }
  node: Pick<AztecNode, "findLeavesIndexes">
}

export function escrowVersionDeps(
  wallet: { pxe: EscrowVersionDeps["pxe"]; node: EscrowVersionDeps["node"] },
  contractService: EscrowVersionDeps["contractService"],
): EscrowVersionDeps {
  return { contractService, pxe: wallet.pxe, node: wallet.node }
}

const ESCROW_FAMILIES: Partial<Record<string, ContractFamily>> = {
  paylinkDirect: "paylinkDirect",
  paylinkEmail: "paylinkEmail",
}

function escrowFamily(paylinkType: string): ContractFamily {
  const family = ESCROW_FAMILIES[paylinkType]
  if (!family) throw new Error(`${paylinkType} is not a paylink escrow`)
  return family
}

/** The interface id this build stamps on the links it mints for `paylinkType`. */
export function currentEscrowInterfaceId(paylinkType: ContractName): string {
  return CURRENT_INTERFACE_IDS[escrowFamily(paylinkType)]
}

/**
 * Escrow versions this build can rebuild for `paylinkType`, newest first: its own compile, then
 * vendored. Vendored artifacts (each multi-MB) load lazily — call `loadArtifact()` only for the
 * version actually used.
 */
export async function escrowVersions(
  deps: Pick<EscrowVersionDeps, "contractService">,
  paylinkType: ContractName,
): Promise<EscrowVersion[]> {
  const family = escrowFamily(paylinkType)
  const current = await deps.contractService.getArtifactForContract(paylinkType)
  return [
    {
      loadArtifact: async () => current,
      classId: await classIdOf(current),
      interfaceId: CURRENT_INTERFACE_IDS[family],
    },
    ...vendoredVersions(family).map((v) => ({
      loadArtifact: () => getVendoredArtifact(v.classId)!,
      classId: v.classId,
      interfaceId: v.interfaceId,
    })),
  ]
}

export function deriveEscrowInstance(
  artifact: ContractArtifact,
  publicKeys: PublicKeys,
): Promise<ContractInstanceWithAddress> {
  return getContractInstanceFromInstantiationParams(artifact, { salt: new Fr(0n), publicKeys })
}

/** Whether an escrow is initialized on chain (any device) — a nullifier-tree read, no PXE state. */
export async function escrowInitializedOnChain(
  deps: Pick<EscrowVersionDeps, "node">,
  instance: ContractInstanceWithAddress,
): Promise<boolean> {
  const initNullifier = await computeSiloedPrivateInitializationNullifier(
    instance.address,
    instance.initializationHash,
  )
  const [leaf] = await deps.node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [
    initNullifier,
  ])
  return leaf?.data !== undefined
}

/**
 * Whether an escrow exists: registered in this PXE (a create pending or mined from this device) or
 * initialized on chain (any device). PXE registration alone is not proof an escrow is the real one
 * on chain — use `escrowInitializedOnChain` where a stale local registration must not win.
 */
export async function escrowInitialized(
  deps: Pick<EscrowVersionDeps, "pxe" | "node">,
  instance: ContractInstanceWithAddress,
): Promise<boolean> {
  if (await deps.pxe.getContractInstance(instance.address)) return true
  return escrowInitializedOnChain(deps, instance)
}

/**
 * The escrow version a link resolves to. A declared interface id outside this build's set fails
 * before any derivation. Without a declaration — links minted by earlier builds — the newest
 * version whose escrow is initialized on chain wins; when none is, the current compile stands,
 * since the deposit may simply not have mined yet. Checked on chain, not via PXE registration, so a
 * stale local registration of a newer candidate can't shadow the real (older) escrow on chain.
 */
export async function escrowVersionForLink(
  deps: EscrowVersionDeps,
  link: { paylinkType: string; publicKeys: PublicKeys; escrowInterfaceId?: string },
): Promise<EscrowVersion> {
  const paylinkType = link.paylinkType as ContractName
  const versions = await escrowVersions(deps, paylinkType)
  const { escrowInterfaceId } = link
  const candidates = escrowInterfaceId
    ? versions.filter((v) => v.interfaceId === escrowInterfaceId)
    : versions
  if (candidates.length === 0) {
    throw new UnsupportedPaylinkVersionError(paylinkType, escrowInterfaceId!)
  }
  if (candidates.length === 1) return candidates[0]!
  for (const candidate of candidates) {
    const artifact = await candidate.loadArtifact()
    const instance = await deriveEscrowInstance(artifact, link.publicKeys)
    if (await escrowInitializedOnChain(deps, instance)) return candidate
  }
  return candidates[0]!
}
