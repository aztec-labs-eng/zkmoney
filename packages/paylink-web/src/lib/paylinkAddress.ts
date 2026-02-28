/**
 * Compute the paylink contract address from a secret and constructor args.
 *
 * Uses the same derivation as PaylinkService / e2e tests:
 *   getContractInstanceFromInstantiationParams(artifact, {
 *     constructorArgs, salt: Fr(0), publicKeys: deriveKeys(secret).publicKeys, deployer: bridgeAddress
 *   })
 */

import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { deriveKeys } from "@aztec/aztec.js/keys"
import { getContractInstanceFromInstantiationParams } from "@aztec/aztec.js/contracts"
import {
  type ContractArtifact,
  type FunctionAbi,
  type FunctionArtifact,
  getAllFunctionAbis,
  NoirCompiledContract,
} from "@aztec/aztec.js/abi"

// Import the L1SendToEmail artifact JSON directly.
// Vite handles JSON imports and will bundle this (~3.8MB).
import l1SendToEmailArtifactJson from "../../../aztec-contracts/src/artifacts/target/l1_send_to_email/l1_send_to_email-L1SendToEmail.json"
import { computeInitializationHash } from "@aztec/stdlib/contract"
import { getDefaultInitializer, loadContractArtifact } from "@aztec/stdlib/abi"

export interface PaylinkConstructorArgs {
  amount: bigint
  commitment: Fr
  token: AztecAddress
  registryAddress: AztecAddress
  fromClaimable: bigint
  untilClaimable: bigint
}

/**
 * Derive the paylink contract address.
 *
 * @param paylinkSecret - Random secret used to derive the paylink's public keys
 * @param args - Constructor arguments for L1SendToEmail
 * @param deployer - The L2 bridge address (deployer of the paylink contract)
 * @returns The deterministic paylink contract address
 */
export async function computePaylinkAddress(
  paylinkSecret: Fr,
  args: PaylinkConstructorArgs,
  deployer: AztecAddress,
): Promise<AztecAddress> {
  const artifact = loadContractArtifact(
    l1SendToEmailArtifactJson as unknown as NoirCompiledContract,
  )
  console.log("artifact: ", artifact.name)

  console.log(
    "args: ",
    args.amount.toString(),
    args.commitment.toString(),
    args.token.toString(),
    args.registryAddress.toString(),
    args.fromClaimable.toString(),
    args.untilClaimable.toString(),
  )

  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    constructorArgs: [
      args.amount,
      args.commitment,
      args.token,
      args.registryAddress,
      args.fromClaimable,
      args.untilClaimable,
    ],
    salt: new Fr(0n),
    publicKeys: (await deriveKeys(paylinkSecret)).publicKeys,
    deployer,
  })
  const constructorArtifact = getConstructorArtifact(artifact, undefined)
  const initHash = await computeInitializationHash(constructorArtifact, [
    args.amount,
    args.commitment,
    args.token,
    args.registryAddress,
    args.fromClaimable,
    args.untilClaimable,
  ])
  console.log("initHash: ", initHash.toString())
  console.log("instance paylink, bridge: ", JSON.stringify(instance, null, 2))

  console.log("instance: ", instance.address.toString())

  return instance.address
}

function getConstructorArtifact(
  artifact: ContractArtifact,
  requestedConstructorArtifact: FunctionArtifact | FunctionAbi | string | undefined,
): FunctionAbi | undefined {
  if (typeof requestedConstructorArtifact === "string") {
    const found = getAllFunctionAbis(artifact).find(
      (fn) => fn.name === requestedConstructorArtifact,
    )
    if (!found) {
      throw new Error(`No constructor found with name ${requestedConstructorArtifact}`)
    }
    return found
  }
  // TODO: shouldn't we check that requestedConstructorArtifact exists on artifact before returning?
  return requestedConstructorArtifact ?? getDefaultInitializer(artifact)
}
