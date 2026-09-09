/**
 * PXE-first binding of a deployed instance whose class this build resolved: fetch the instance,
 * refuse it when the chain runs a different class than the declaration, then register class and
 * instance so a service bound to the address picks the right artifact out of the PXE.
 */
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { type CrossGenerationPXE, registerContractInPXE } from "@obsidion/contracts"
import type { SupportedContractVersion } from "./contractVersions.js"

export interface VendoredInstanceNode {
  getContract(address: AztecAddress): Promise<ContractInstanceWithAddress | undefined>
}

export type RegisterVendoredInstanceResult =
  | { ok: true; instance: ContractInstanceWithAddress }
  | { ok: false; reason: "not-deployed" }
  | { ok: false; reason: "class-mismatch"; onChainClassId: string }

export async function registerVendoredInstance(
  deps: { pxe: CrossGenerationPXE; node: VendoredInstanceNode },
  address: AztecAddress,
  version: SupportedContractVersion,
): Promise<RegisterVendoredInstanceResult> {
  const instance = await deps.node.getContract(address)
  if (!instance) return { ok: false, reason: "not-deployed" }
  const onChainClassId = instance.currentContractClassId.toString().toLowerCase()
  if (onChainClassId !== version.classId)
    return { ok: false, reason: "class-mismatch", onChainClassId }
  await registerContractInPXE(deps.pxe, instance, await version.loadArtifact())
  return { ok: true, instance }
}
