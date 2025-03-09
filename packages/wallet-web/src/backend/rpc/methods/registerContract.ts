import { AztecNode } from "@aztec/aztec.js"
import { decodeRegisterContracts } from "@shieldswap/wallet-sdk/internal"
import { PXE } from "@aztec/aztec.js"
import { SerializedRegisterContract } from "@shieldswap/wallet-sdk/internal"

export async function registerContracts(
  aztecNode: AztecNode,
  pxe: PXE,
  serialized: SerializedRegisterContract[],
) {
  const contracts = await Promise.all(
    (
      await decodeRegisterContracts(serialized)
    ).map(async (c) => {
      const instance = c.instance ?? (await aztecNode.getContract(c.address))
      if (!instance) {
        // fails the whole RPC call if instance not found
        throw new Error(`no contract instance found for ${c.address}`)
      }

      const artifact =
        c.artifact ??
        // TODO: try to fetch artifact from aztecscan or a similar service
        (await pxe.getContractClassMetadata(instance.contractClassId, true)).artifact
      if (!artifact) {
        // fails the whole RPC call if artifact not found
        throw new Error(`no contract artifact found for ${c.address}`)
      }

      return {
        instance: {
          ...instance,
          address: c.address,
        },
        artifact,
      }
    }),
  )
  for (const contract of contracts) {
    await pxe.registerContract(contract)
  }
}
