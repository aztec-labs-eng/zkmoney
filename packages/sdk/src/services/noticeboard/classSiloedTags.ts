// Logs of a contract that is never deployed. Its address is a function of its class, and a log's
// tag is siloed by the emitting address, so a reader silos a tag under the address of every class
// the contract has had here.

import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import { computeSiloedPrivateLogFirstField } from "@aztec-labs/stdlib/hash"
import { SiloedTag } from "@aztec-labs/stdlib/logs"
import type { ContractName } from "@obsidion/core/types"
import type { ContractService } from "@obsidion/contracts"
import { escrowInstancesForClasses } from "../paylink/escrow/paylinkEscrow.js"

/** A contract's classes here and their artifacts. */
export type ContractClasses = Pick<ContractService, "getArtifactForClass" | "getKnownClassIds">

/** Salt 0, no initializer, no keys: the address follows from the class. */
export function classOnlyInstance(
  artifact: ContractArtifact,
): Promise<ContractInstanceWithAddress> {
  return getContractInstanceFromInstantiationParams(artifact, { salt: new Fr(0n) })
}

/** `contract`'s address under every class it has had here, the bundled one first. */
export async function classOnlyAddresses(
  classes: ContractClasses,
  contract: ContractName,
): Promise<AztecAddress[]> {
  const classIds = await classes.getKnownClassIds(contract)
  const bundled = await classes.getArtifactForClass(classIds[0]!, contract)
  const instances = await escrowInstancesForClasses(await classOnlyInstance(bundled), classIds)
  return instances.map((instance) => instance.address)
}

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
