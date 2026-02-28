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
import { FieldLike, NoirCompiledContract } from "@aztec/aztec.js/abi"
import { poseidon2Hash } from "@zkpassport/poseidon2"

// Import the L1SendToEmail artifact JSON directly.
// Vite handles JSON imports and will bundle this (~3.8MB).
import l1SendToEmailArtifactJson from "../../../aztec-contracts/src/artifacts/target/l1_send_to_email/l1_send_to_email-L1SendToEmail.json"
import { loadContractArtifact } from "@aztec/stdlib/abi"

const EMAIL_LEN = 64
export interface PaylinkConstructorArgs {
  amount: bigint
  commitment: FieldLike
  token: AztecAddress
  registryAddress: AztecAddress
  fromClaimable: bigint
  untilClaimable: bigint
}

// compute the commitment hash for the paylink
export async function computeCommitmentHash(input: string): Promise<FieldLike> {
  if (typeof input !== "string") throw new Error("Input must be a string")
  if (input.trim().length === 0) throw new Error("Input must not be empty")

  // Validate basic email format
  if (!input.includes("@")) throw new Error("Input must be valid")
  if (input.indexOf("@") <= 0) throw new Error("Input must have characters before @")
  if (input.indexOf("@") >= input.length - 1) throw new Error("Input must have characters after @")

  // Check for truncation
  const emailByteLength = new TextEncoder().encode(input).length
  if (emailByteLength > EMAIL_LEN) throw new Error(`Email exceeds ${EMAIL_LEN} byte limit`)

  // Hash the email using poseidon
  const emailBytes = stringToFixedByteArray(input, EMAIL_LEN)
  const emailFields = bytesToFields(emailBytes)
  const emailHash = poseidon2Hash(emailFields)

  return emailHash
}

/**
 * Derive the paylink contract address.
 *
 * @param paylinkSecret - Random secret used to derive the paylink's public keys
 * @param args - Constructor arguments for L1SendToEmail
 * @param deployer - The L2 bridge address (deployer of the paylink contract)
 * @returns The deterministic paylink contract address and initialization hash
 */
export async function computePaylinkAddress(
  paylinkSecret: Fr,
  args: PaylinkConstructorArgs,
  deployer: AztecAddress,
): Promise<{ address: AztecAddress; initHash: Fr }> {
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
  console.log("initHash: ", instance.initializationHash.toString())
  console.log("instance paylink, bridge: ", JSON.stringify(instance, null, 2))

  console.log("instance: ", instance.address.toString())

  return { address: instance.address, initHash: instance.initializationHash }
}

export function stringToFixedByteArray(string: string, length: number): Uint8Array {
  const encoder = new TextEncoder() // UTF-8 encoder
  const encoded = encoder.encode(string) // Encode the email (e.g., 23 bytes for "niallcheetham@gmail.com")
  const fixedArray = new Uint8Array(length) // Initializes 64-byte array filled with zeros

  // Copy the encoded email into the fixed array
  fixedArray.set(encoded.slice(0, length)) // Truncate if necessary
  return fixedArray
}

export function bytesToFields(bytes: Uint8Array): bigint[] {
  return Array.from(bytes, (byte) => BigInt(byte))
}
