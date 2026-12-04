// A contract's address is a function of its class. A contract that is never deployed, or a set of
// escrows a class upgrade moves, is therefore found under each class it has had in a deployment.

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

/** A contract's classes here and their artifacts. */
export type ContractClasses = Pick<ContractService, "getArtifactForClass" | "getKnownClassIds">

/** The same instance under each of `classIds`, `instance` itself first. */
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

const classOnlyInstances = new WeakMap<ContractArtifact, Promise<ContractInstanceWithAddress>>()

/**
 * Salt 0, no initializer, no keys: the address follows from the class. Kept per artifact, since
 * hashing the class dominates the derivation.
 */
export function classOnlyInstance(
  artifact: ContractArtifact,
): Promise<ContractInstanceWithAddress> {
  let instance = classOnlyInstances.get(artifact)
  if (!instance) {
    instance = getContractInstanceFromInstantiationParams(artifact, { salt: new Fr(0n) })
    classOnlyInstances.set(artifact, instance)
    instance.catch(() => classOnlyInstances.delete(artifact))
  }
  return instance
}

/** `contract`'s bundled class alone, for a reader with no contract service, such as a signed-out browser. */
export const bundledClasses = (contract: ContractName): ContractClasses => ({
  getArtifactForClass: () => getHardcodedArtifact(contract),
  getKnownClassIds: async () => {
    const instance = await classOnlyInstance(await getHardcodedArtifact(contract))
    return [instance.currentContractClassId.toString().toLowerCase()]
  },
})

/** A {@link classOnlyInstance} contract's address under every class it has had here, the bundled one first. */
export async function classOnlyAddresses(
  classes: ContractClasses,
  contract: ContractName,
): Promise<AztecAddress[]> {
  const classIds = await classes.getKnownClassIds(contract)
  const bundled = await classes.getArtifactForClass(classIds[0]!, contract)
  const instances = await instanceUnderClasses(await classOnlyInstance(bundled), classIds)
  return instances.map((instance) => instance.address)
}
