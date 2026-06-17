import { BasePaylinkProcessor, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js"
import { ContractName, DEFAULT_CONTRACTS } from "@obsidion/contracts"
import {
  CommitmentInput,
  EmailCommitmentInput,
  ClaimInput,
  isZkProofClaimInput,
  ZkProofClaimInput,
} from "../types.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { bytesToFields, EMAIL_LEN, stringToFixedByteArray } from "../../../email/utils.js"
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
  async computeCommitmentHash(input?: CommitmentInput): Promise<FieldLike> {
    assert(input !== undefined, "Email paylink requires a commitment input")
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
   * Get the paylinkEmail contract name
   */
  getContractName(): ContractName {
    return DEFAULT_CONTRACTS.paylinkEmail
  }

  /**
   * Get constructor arguments for paylinkEmail contract
   * Includes registry_address for email verification
   */
  getConstructorArgs(args: PaylinkConstructorArgs): unknown[] {
    // Matches PaylinkEmail.deposit(amount, oidc_key_registry, vkey_hash, emailhash,
    // from_claimable, until_claimable) (ULT-79: registry + vkey are now per-paylink init args).
    assert(args.registry_address !== undefined, "email paylink requires an oidc_key_registry address")
    assert(args.vkey_hash !== undefined, "email paylink requires a vkey_hash")
    return [
      args.amount,
      args.registry_address,
      args.vkey_hash,
      args.hash,
      args.from_claimable,
      args.until_claimable,
    ]
  }

  /**
   * Parse JWT and encode into EncodedJwtInput for the contract.
   * Supports Google (plain string or provider: 'google') and Apple (provider: 'apple' with authorizationCode).
   * @param proof - Raw JWT string (treated as Google), GoogleEmailClaimInput, or AppleEmailClaimInput
   */
  async prepareClaimInputs(proof: ClaimInput): Promise<ZkProofClaimInput> {
    assert(isZkProofClaimInput(proof), "zkProof is required for email ZK claim")
    const input = proof
    assert(input.zkProof.vkey?.length === 115, "vkey must have 115 fields")
    assert(input.zkProof.proof?.length === 500, "proof must have 500 fields")
    assert(input.zkProof.public_inputs?.length === 7, "public_inputs must have 7 entries")
    return input
  }
}
