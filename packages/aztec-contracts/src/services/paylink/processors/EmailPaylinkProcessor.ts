import { Fr } from "@aztec/aztec.js/fields"
import { BasePaylinkProcessor, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js"
import { ContractName } from "../../contractService/types.js"
import { DEFAULT_CONTRACTS } from "../../contractService/constants.js"
import { PaylinkType } from "../../PaylinkService.js"
import { CommitmentInput, EmailCommitmentInput, ClaimInput, EmailClaimInput } from "../types.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  bytesToFields,
  EMAIL_LEN,
  stringToFixedByteArray,
  EncodedJwtInput,
  encodeJwtInput,
  prepareJwtFromGoogle,
} from "../../../email/utils.js"
import { PublicKeyRegistry } from "../../../email/PublicKeyRegistry.js"
import { FieldLike } from "@aztec/aztec.js/abi"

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
    const email = typeof input === "string" ? input : (input as EmailCommitmentInput).email

    // Hash the email using poseidon2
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
   * Get constructor arguments for sendToEmail contract
   * Includes registry_address for email verification
   */
  getConstructorArgs(args: PaylinkConstructorArgs): unknown[] {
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
   * Parse raw JWT string and encode into EncodedJwtInput for the contract.
   * @param proof - Raw JWT string from Google
   */
  async prepareClaimInputs(proof: ClaimInput): Promise<EncodedJwtInput> {
    const publicKeyRegistry = new PublicKeyRegistry()
    const { input } = await prepareJwtFromGoogle(proof as EmailClaimInput, publicKeyRegistry)
    return encodeJwtInput(input)
  }

  /**
   * Get paylink type
   */
  getPaylinkType(): PaylinkType {
    return "email"
  }
}
