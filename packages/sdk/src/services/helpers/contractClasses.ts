import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  computeContractAddressFromInstance,
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import type { ContractName } from "@obsidion/core/types"
import { type ContractService, getHardcodedArtifact } from "@obsidion/contracts"

export type ContractClasses = Pick<ContractService, "getArtifactForClass" | "getKnownClassIds">

export async function instanceUnderClasses(
  instance: ContractInstanceWithAddress,
  classIds: string[],
): Promise<ContractInstanceWithAddress[]> {
  const { address: _, ...fields } = instance
  const own = instance.currentContractClassId.toString()
  const others = await Promise.all(
    classIds
      .filter((id) => id !== own)
      .map(async (id) => {
        const classId = Fr.fromHexString(id)
        const swapped = {
          ...fields,
          currentContractClassId: classId,
          originalContractClassId: classId,
        }
        return { ...swapped, address: await computeContractAddressFromInstance(swapped) }
      }),
  )
  return [instance, ...others]
}

export function classOnlyInstance(
  artifact: ContractArtifact,
): Promise<ContractInstanceWithAddress> {
  return getContractInstanceFromInstantiationParams(artifact, { salt: new Fr(0n) })
}

export const bundledClasses = (contract: ContractName): ContractClasses => ({
  getArtifactForClass: () => getHardcodedArtifact(contract),
  getKnownClassIds: async () => {
    const instance = await classOnlyInstance(await getHardcodedArtifact(contract))
    return [instance.currentContractClassId.toString().toLowerCase()]
  },
})

export async function classOnlyAddresses(
  classes: ContractClasses,
  contract: ContractName,
): Promise<AztecAddress[]> {
  const classIds = await classes.getKnownClassIds(contract)
  const bundled = await classes.getArtifactForClass(classIds[0]!, contract)
  const instances = await instanceUnderClasses(await classOnlyInstance(bundled), classIds)
  return instances.map((instance) => instance.address)
}
