// Logs of a contract that is never deployed. A log's tag is siloed by the emitting address, so a
// reader silos a tag under the address of every class the contract has had here.

import type { Fr } from "@aztec-labs/aztec.js/fields"
import { computeSiloedPrivateLogFirstField } from "@aztec-labs/stdlib/hash"
import { SiloedTag } from "@aztec-labs/stdlib/logs"
import type { ContractName } from "@obsidion/core/types"
import { classOnlyAddresses, type ContractClasses } from "../helpers/contractClasses.js"

/** `tag` siloed under each of `contract`'s addresses, in their order. */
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
