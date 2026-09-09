/**
 * Turns what a deployment declares about a contract (class id + interface id) into a
 * supported/unsupported answer, before any PXE or RPC call. Supported means this build has both
 * the artifact for that class (vendored, or its own compile) and an adapter for that interface.
 * Anything else is unsupported with a reason, never inferred from a git sha or a node read.
 */
import type { ContractArtifact } from "@aztec/stdlib/abi"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import {
  type ContractFamily,
  CURRENT_INTERFACE_IDS,
  DEFAULT_CONTRACTS,
  OXIDE_TUPLE_FAMILIES,
  SUPPORTED_INTERFACE_IDS,
} from "@obsidion/core/constants"
import type { DeclaredContractVersion, OxideEnvTuple } from "@obsidion/core/types"
import {
  getHardcodedArtifact,
  getSipaBroadcasterArtifact,
  getVendoredArtifact,
  vendoredVersion,
} from "@obsidion/contracts"

export type UnsupportedReason =
  | "no-declaration"
  | "unknown-interface"
  | "no-artifact"
  | "class-mismatch"

export interface SupportedContractVersion {
  supported: true
  family: ContractFamily
  classId: string
  interfaceId: string
  loadArtifact: () => Promise<ContractArtifact>
}

export interface UnsupportedContractVersion {
  supported: false
  family: ContractFamily
  reason: UnsupportedReason
  classId?: string
  interfaceId?: string
}

export type ContractVersionResolution = SupportedContractVersion | UnsupportedContractVersion

const CURRENT_ARTIFACT: Record<ContractFamily, () => Promise<ContractArtifact>> = {
  oxideToken: () => getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken),
  sipaBroadcaster: () => getSipaBroadcasterArtifact(),
  paylinkDirect: () => getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect),
  paylinkEmail: () => getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkEmail),
  claimFpc: () => getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc),
}

const classIds = new WeakMap<ContractArtifact, Promise<string>>()

/** An artifact's lowercase class id, computed once per artifact object. */
export function classIdOf(artifact: ContractArtifact): Promise<string> {
  let promise = classIds.get(artifact)
  if (!promise) {
    promise = getContractClassFromArtifact(artifact).then((cls) => cls.id.toString().toLowerCase())
    promise.catch(() => classIds.delete(artifact))
    classIds.set(artifact, promise)
  }
  return promise
}

/** The class id of this build's own artifact for `family`. */
export async function currentClassId(family: ContractFamily): Promise<string> {
  return classIdOf(await CURRENT_ARTIFACT[family]())
}

export function isSupportedInterface(family: ContractFamily, interfaceId: string): boolean {
  return (SUPPORTED_INTERFACE_IDS[family] as readonly string[]).includes(interfaceId)
}

export async function resolveContractVersion(
  family: ContractFamily,
  declared: DeclaredContractVersion | undefined,
): Promise<ContractVersionResolution> {
  if (!declared) return { supported: false, family, reason: "no-declaration" }
  const classId = declared.classId.toLowerCase()
  const { interfaceId } = declared
  if (!isSupportedInterface(family, interfaceId)) {
    return { supported: false, family, reason: "unknown-interface", classId, interfaceId }
  }
  const vendored = vendoredVersion(classId)
  if (vendored) {
    if (vendored.family !== family || vendored.interfaceId !== interfaceId) {
      // The declaration disagrees with what the vendored compile is: treat as unknown code.
      return { supported: false, family, reason: "no-artifact", classId, interfaceId }
    }
    return {
      supported: true,
      family,
      classId,
      interfaceId,
      loadArtifact: () => getVendoredArtifact(classId)!,
    }
  }
  if (classId === (await currentClassId(family))) {
    return { supported: true, family, classId, interfaceId, loadArtifact: CURRENT_ARTIFACT[family] }
  }
  return { supported: false, family, reason: "no-artifact", classId, interfaceId }
}

/** The version a deployed instance runs, from its on-chain class: vendored, this build's own, or unsupported. */
export async function resolveDeployedVersion(
  family: ContractFamily,
  node: {
    getContract(
      address: AztecAddress,
    ): Promise<{ currentContractClassId: { toString(): string } } | undefined>
  },
  address: AztecAddress,
): Promise<ContractVersionResolution> {
  const instance = await node.getContract(address)
  if (!instance) return { supported: false, family, reason: "no-artifact" }
  const classId = instance.currentContractClassId.toString().toLowerCase()
  const vendored = vendoredVersion(classId)
  if (vendored?.family === family) {
    return resolveContractVersion(family, { classId, interfaceId: vendored.interfaceId })
  }
  return resolveContractVersion(family, { classId, interfaceId: CURRENT_INTERFACE_IDS[family] })
}

export interface OxideTupleVersions {
  token: ContractVersionResolution
  broadcaster: ContractVersionResolution
}

/** The two oxide contracts a retired lane calls, resolved from the tuple's declarations. */
export async function resolveOxideTupleVersions(tuple: OxideEnvTuple): Promise<OxideTupleVersions> {
  const [token, broadcaster] = await Promise.all([
    resolveContractVersion(OXIDE_TUPLE_FAMILIES.l2Token, tuple.contracts?.l2Token),
    resolveContractVersion(
      OXIDE_TUPLE_FAMILIES.l2SipaBroadcaster,
      tuple.contracts?.l2SipaBroadcaster,
    ),
  ])
  return { token, broadcaster }
}
