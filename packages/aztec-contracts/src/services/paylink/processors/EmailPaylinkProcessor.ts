import { BasePaylinkProcessor, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js"
import { ContractName } from "../../contractService/types.js"
import { DEFAULT_CONTRACTS } from "../../contractService/constants.js"
import { CommitmentInput, EmailCommitmentInput, ClaimInput, EmailClaimInput } from "../types.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  bytesToFields,
  EMAIL_LEN,
  stringToFixedByteArray,
  EncodedJwtInput,
  encodeJwtInput,
  prepareJwtFromProvider,
} from "../../../email/utils.js"
import { PublicKeyRegistry } from "../../../email/PublicKeyRegistry.js"
import { FieldLike } from "@aztec/aztec.js/abi"
import assert from "assert"

/**
 * Processor for email-based paylinks
 * Commits to the hash of the recipient's email address
 */
export class EmailPaylinkProcessor extends BasePaylinkProcessor {
  /**
   * Compute email hash using poseidon2
   * @param input - Email string or EmailCommitmentInput
   * @returns The email hash as Fr
   */
  async computeCommitmentHash(input: CommitmentInput): Promise<FieldLike> {
    const email = typeof input === "string" ? input : (input as EmailCommitmentInput)?.email

    assert(typeof email === "string", "Email must be a string")
    assert(email.trim().length > 0, "Email must not be empty")

    // Validate basic email format
    assert(email.includes("@"), "Email must be valid")
    assert(email.indexOf("@") > 0, "Email must have characters before @")
    assert(email.indexOf("@") < email.length - 1, "Email must have characters after @")

    // Check for truncation
    const emailByteLength = new TextEncoder().encode(email).length
    assert(emailByteLength <= EMAIL_LEN, `Email exceeds ${EMAIL_LEN} byte limit`)

    // Hash the email using poseidon
    const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
    const emailFields = bytesToFields(emailBytes)
    const emailHash = poseidon2Hash(emailFields)

    return emailHash
  }

  /**
   * Get the sendToEmail contract name
   */
  getContractName(): ContractName {
    return DEFAULT_CONTRACTS.sendToEmail
  }

  /**
   * Get the L1 contract name for email paylinks
   */
  getL1ContractName(): ContractName {
    return DEFAULT_CONTRACTS.l1SendToEmail
  }

  /**
   * Get constructor arguments for sendToEmail contract
   * Includes registry_address for email verification
   */
  getConstructorArgs(args: PaylinkConstructorArgs): unknown[] {
    // Email paylinks require registry_address
    assert(
      args.registry_address !== undefined && args.registry_address !== null,
      "registry_address is required for email paylinks",
    )

    return [
      args.amount,
      args.hash,
      args.token,
      args.registry_address, // Email registry is required
      args.from_claimable,
      args.until_claimable,
    ]
  }

  /**
   * Parse JWT and encode into EncodedJwtInput for the contract.
   * Supports Google (plain string or provider: 'google') and Apple (provider: 'apple' with authorizationCode).
   * @param proof - Raw JWT string (treated as Google), GoogleEmailClaimInput, or AppleEmailClaimInput
   */
  async prepareClaimInputs(proof: ClaimInput): Promise<EncodedJwtInput> {
    const publicKeyRegistry = new PublicKeyRegistry()
    const claimInput = proof as EmailClaimInput

    let result: Awaited<ReturnType<typeof prepareJwtFromProvider>>

    if (typeof claimInput === "string" || claimInput.provider === "google") {
      const jwt = typeof claimInput === "string" ? claimInput : claimInput.jwt
      const nonce_preimage = typeof claimInput === "string" ? 0n : claimInput.nonce_preimage
      result = await prepareJwtFromProvider(jwt, nonce_preimage, publicKeyRegistry, "google")
    } else if (claimInput.provider === "apple") {
      result = await prepareJwtFromProvider(
        claimInput.jwt,
        claimInput.nonce_preimage,
        publicKeyRegistry,
        "apple",
      )
    } else {
      throw new Error(
        `Invalid email claim input: expected string, { provider: 'google', jwt } or { provider: 'apple', jwt, authorizationCode }`,
      )
    }

    return encodeJwtInput(result.input)
  }
}
