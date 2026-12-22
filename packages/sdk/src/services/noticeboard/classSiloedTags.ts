import type { Fr } from "@aztec-labs/aztec.js/fields"
import { computeSiloedPrivateLogFirstField } from "@aztec-labs/stdlib/hash"
import { SiloedTag } from "@aztec-labs/stdlib/logs"
import type { ContractName } from "@obsidion/core/types"
import { classOnlyAddresses, type ContractClasses } from "../helpers/contractClasses.js"

export async function classSiloedTags(
  classes: ContractClasses,
  contract: ContractName,
  tag: Fr,
): Promise<SiloedTag[]> {
  return Promise.all(
    (await classOnlyAddresses(classes, contract)).map(
      async (address) => new SiloedTag(await computeSiloedPrivateLogFirstField(address, tag)),
    ),
  )
}
