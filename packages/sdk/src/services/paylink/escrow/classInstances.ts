import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  computeContractAddressFromInstance,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"

/** The same keys' escrow under each of `classIds`, `instance` itself first. */
export async function escrowInstancesForClasses(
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
