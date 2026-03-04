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

// Import artifact JSONs directly.
// Vite handles JSON imports and will bundle these.
// Import artifact JSONs directly.
// Vite handles JSON imports and will bundle these.
import l1SendToEmailArtifactJson from "../../../aztec-contracts/src/artifacts/target/l1_send_to_email/l1_send_to_email-L1SendToEmail.json"
import l1TwitterTLSArtifactJson from "../../../aztec-contracts/src/artifacts/target/l1_twitter_tls/l1_twitter_tls-L1TwitterTLS.json"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { Buffer } from "buffer"
import type { BindToType } from "src/types"

const EMAIL_LEN = 64

export interface PaylinkConstructorArgs {
  amount: bigint
  commitment: FieldLike
  token: AztecAddress
  registryAddress?: AztecAddress
  fromClaimable: bigint
  untilClaimable: bigint
  senderHash: FieldLike
}

/**
 * Compute commitment hash for email (poseidon2 of padded email bytes)
 */
export async function computeEmailCommitmentHash(email: string): Promise<FieldLike> {
  if (typeof email !== "string") throw new Error("Input must be a string")
  if (email.trim().length === 0) throw new Error("Input must not be empty")

  // Validate basic email format
  if (!email.includes("@")) throw new Error("Input must be valid")
  if (email.indexOf("@") <= 0) throw new Error("Input must have characters before @")
  if (email.indexOf("@") >= email.length - 1) throw new Error("Input must have characters after @")
  if (!email.includes("@")) throw new Error("Input must be valid")
  if (email.indexOf("@") <= 0) throw new Error("Input must have characters before @")
  if (email.indexOf("@") >= email.length - 1) throw new Error("Input must have characters after @")

  // Check for truncation
  const emailByteLength = new TextEncoder().encode(email).length
  if (emailByteLength > EMAIL_LEN) throw new Error(`Email exceeds ${EMAIL_LEN} byte limit`)

  // Hash the email using poseidon
  const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
  const emailFields = bytesToFields(emailBytes)
  const emailHash = poseidon2Hash(emailFields)

  return emailHash
}

/**
 * Compute commitment hash for Twitter username (SHA-256 of quoted username)
 * Matches TwitterPaylinkProcessor.computeCommitmentHash() logic
 */
export async function computeTwitterCommitmentHash(username: string): Promise<FieldLike> {
  if (typeof username !== "string") throw new Error("Username must be a string")

  // Remove all leading/trailing quotes (both single and double)
  // username = username.replace(/^["']|["']$/g, "")
  // if (username.length === 0) throw new Error("Username must not be empty")
  // username = `"${username}"`

  const usernameBytes = Buffer.from(username, "utf8")
  const usernameHash = sha256(usernameBytes)
  const usernameFr = Fr.fromBufferReduce(Buffer.from(usernameHash))
  console.log("usernameFr", usernameFr.toString())
  // is it the same as what we expect
  const expectedCommitment = Fr.fromBufferReduce(
    Buffer.from("681f6b27499e9f83b44879457cc15e122319b76bae43281e99b2a8d880a96a5c", "hex"),
  )
  console.log("expectedCommitment", expectedCommitment.toString())
  return usernameFr
}

/**
 * Compute commitment hash dispatching by bind type.
 * email → poseidon2 hash, x-username → SHA-256 hash
 */
export async function computeCommitmentHash(
  input: string,
  bindTo: BindToType = "email",
): Promise<FieldLike> {
  switch (bindTo) {
    case "email":
      return computeEmailCommitmentHash(input)
    case "x-username":
      return computeTwitterCommitmentHash(input)
    default:
      throw new Error(`Unsupported bindTo type: ${bindTo}`)
  }
}

/**
 * Get the artifact for a given paylink type.
 * Currently only l1SendToEmail has a compiled artifact;
 * l1TwitterTLS will be added when the Noir contract is ready.
 */
function getArtifactForType(paylinkType: string = "l1SendToEmail") {
  switch (paylinkType) {
    case "l1SendToEmail":
      return loadContractArtifact(l1SendToEmailArtifactJson as unknown as NoirCompiledContract)
    // l1TwitterTLS artifact will be added here once the Noir contract is compiled
    case "l1TwitterTLS":
      return loadContractArtifact(l1TwitterTLSArtifactJson as unknown as NoirCompiledContract)
    default:
      throw new Error(`No artifact available for paylink type: ${paylinkType}`)
  }
}

/**
 * Build the constructor args array for the given paylink type.
 * Email includes registryAddress (6 args), Twitter omits it (5 args).
 */
function buildConstructorArgs(
  args: PaylinkConstructorArgs,
  paylinkType: string = "l1SendToEmail",
): unknown[] {
  if (paylinkType === "l1TwitterTLS") {
    // Twitter: no registryAddress
    return [
      args.amount,
      args.commitment,
      args.token,
      args.fromClaimable,
      args.untilClaimable,
      args.senderHash,
    ]
  }
  // Email (default): includes registryAddress
  return [
    args.amount,
    args.commitment,
    args.token,
    args.registryAddress,
    args.fromClaimable,
    args.untilClaimable,
    args.senderHash,
  ]
}

/**
 * Derive the paylink contract address.
 *
 * @param paylinkSecret - Random secret used to derive the paylink's public keys
 * @param args - Constructor arguments
 * @param args - Constructor arguments
 * @param deployer - The L2 bridge address (deployer of the paylink contract)
 * @param paylinkType - The paylink contract type (default: "l1SendToEmail")
 * @param paylinkType - The paylink contract type (default: "l1SendToEmail")
 * @returns The deterministic paylink contract address and initialization hash
 */
export async function computePaylinkAddress(
  paylinkSecret: Fr,
  args: PaylinkConstructorArgs,
  deployer: AztecAddress,
  paylinkType: string = "l1SendToEmail",
): Promise<{ address: AztecAddress; initHash: Fr }> {
  const artifact = getArtifactForType(paylinkType)
  console.log("artifact: ", artifact.name)

  const constructorArgs = buildConstructorArgs(args, paylinkType)

  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    constructorArgs,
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
