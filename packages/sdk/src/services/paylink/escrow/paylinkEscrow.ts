import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  type ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec-labs/stdlib/contract"
import { siloNullifier } from "@aztec-labs/stdlib/hash"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import { type ContractService, DEFAULT_CONTRACTS, type ContractName } from "@obsidion/contracts"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { instanceUnderClasses } from "../../helpers/contractClasses.js"
import type { PaylinkParams } from "../PaylinkService.js"
import { assertLinkClass, LINK_CLASS_REFUSAL } from "../link/paylinkInlineCodec.js"
import { derivePaylinkKeys, type PaylinkKeyMaterial } from "./paylinkKeys.js"

export type PaylinkFlavor = "direct" | "email"

export const PAYLINK_NOTE_STORAGE_SLOT = 1n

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

export async function paylinkEscrowInstance(
  contractService: Pick<ContractService, "getArtifactForContract">,
  flavor: PaylinkFlavor,
  secret: Fr,
  fallbackKeyHash: Fr,
): Promise<ContractInstanceWithAddress> {
  const artifact = await contractService.getArtifactForContract(paylinkTypeOf(flavor))
  const keys = await derivePaylinkKeys({ secretKey: secret, fallbackKeyHash })
  return getContractInstanceFromInstantiationParams(artifact, {
    salt: new Fr(0n),
    publicKeys: keys.publicKeys,
  })
}

export async function escrowInstancesForKnownClasses(
  contractService: Pick<ContractService, "getKnownClassIds">,
  paylinkType: ContractName,
  instance: ContractInstanceWithAddress,
): Promise<ContractInstanceWithAddress[]> {
  return instanceUnderClasses(instance, await contractService.getKnownClassIds(paylinkType))
}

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
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    salt: new Fr(0n),
    publicKeys: keys.publicKeys,
  })
  assertLinkClass(params, instance)
  return { artifact, keys, instance }
}
