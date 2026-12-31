import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  computeContractAddressFromInstance,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import type { PublicKeys } from "@aztec-labs/stdlib/keys"
import { siloNullifier } from "@aztec-labs/stdlib/hash"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import { type ContractService, DEFAULT_CONTRACTS, type ContractName } from "@obsidion/contracts"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { classOnlyInstance, instanceUnderClasses } from "../../helpers/contractClasses.js"
import type { PaylinkParams } from "../PaylinkService.js"
import { assertLinkClass, LINK_CLASS_REFUSAL } from "../link/paylinkInlineCodec.js"
import { derivePaylinkKeys, type PaylinkKeyMaterial } from "./paylinkKeys.js"

export type PaylinkFlavor = "direct" | "email"

/** Both escrows keep the note in their first storage slot. */
export const PAYLINK_NOTE_STORAGE_SLOT = 1n

/**
 * The L2 block whose transaction spent the escrow, by claim or refund; undefined while it is
 * unspent. The escrow never nullifies its note, so a PXE lists the note as active after a spend.
 * Every claim and refund runs the escrow's `_get_note`, which pushes its own marker instead:
 * noir stdlib's `Poseidon2::hash([contract_address, storage_slot], 2)`, siloed to the escrow.
 * `@zkpassport/poseidon2` matches that hash; aztec's `poseidon2HashWithSeparator` does not.
 */
export async function escrowSpentAt(
  node: Pick<AztecNode, "findLeavesIndexes">,
  escrow: AztecAddress,
): Promise<number | undefined> {
  const marker = new Fr(poseidon2Hash([escrow.toBigInt(), PAYLINK_NOTE_STORAGE_SLOT]))
  const [leaf] = await node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [
    await siloNullifier(escrow, marker),
  ])
  return leaf?.data === undefined ? undefined : Number(leaf.l2BlockNumber)
}

export function paylinkTypeOf(flavor: PaylinkFlavor): ContractName {
  return flavor === "email" ? DEFAULT_CONTRACTS.paylinkEmail : DEFAULT_CONTRACTS.paylinkDirect
}

/**
 * The escrow `publicKeys` derive under `artifact`'s class: salt 0 and no initializer. Equal to
 * `getContractInstanceFromInstantiationParams(artifact, { salt: 0, publicKeys })`, but hashes the
 * class once per artifact rather than once per escrow.
 */
export async function escrowInstance(
  artifact: ContractArtifact,
  publicKeys: PublicKeys,
): Promise<ContractInstanceWithAddress> {
  const { address: _, ...fields } = await classOnlyInstance(artifact)
  const instance = { ...fields, publicKeys }
  return { ...instance, address: await computeContractAddressFromInstance(instance) }
}

/**
 * The escrow a secret and fallback key hash derive under the flavor's current class: salt 0, no
 * initializer, so the address is a pure function of the class and the keys. What a transfer's
 * paylink lane is checked against.
 */
export async function paylinkEscrowInstance(
  contractService: Pick<ContractService, "getArtifactForContract">,
  flavor: PaylinkFlavor,
  secret: Fr,
  fallbackKeyHash: Fr,
): Promise<ContractInstanceWithAddress> {
  const artifact = await contractService.getArtifactForContract(paylinkTypeOf(flavor))
  const keys = await derivePaylinkKeys({ secretKey: secret, fallbackKeyHash })
  return escrowInstance(artifact, keys.publicKeys)
}

/** The escrow under every class the flavor has had in this deployment, `instance` itself first. */
export async function escrowInstancesForKnownClasses(
  contractService: Pick<ContractService, "getKnownClassIds">,
  paylinkType: ContractName,
  instance: ContractInstanceWithAddress,
): Promise<ContractInstanceWithAddress[]> {
  return instanceUnderClasses(instance, await contractService.getKnownClassIds(paylinkType))
}

/**
 * The escrow a link addresses, under the class the link carries: the bundled artifact when it is
 * that class, else the reviewed historical one. A class this deployment never reviewed is refused.
 */
export async function linkEscrow(
  contractService: Pick<ContractService, "getArtifactForClass" | "getKnownClassIds">,
  params: Pick<PaylinkParams, "paylinkType" | "classId" | "secret" | "fallbackKeyHash">,
): Promise<{
  artifact: ContractArtifact
  keys: PaylinkKeyMaterial
  instance: ContractInstanceWithAddress
}> {
  const paylinkType = params.paylinkType as ContractName
  const classId = params.classId.toString()
  const artifact = await contractService
    .getArtifactForClass(classId, paylinkType)
    .catch(async (error: unknown) => {
      if ((await contractService.getKnownClassIds(paylinkType)).includes(classId)) throw error
      throw new Error(LINK_CLASS_REFUSAL)
    })
  const keys = await derivePaylinkKeys({
    secretKey: params.secret,
    fallbackKeyHash: params.fallbackKeyHash,
  })
  const instance = await escrowInstance(artifact, keys.publicKeys)
  assertLinkClass(params, instance)
  return { artifact, keys, instance }
}
