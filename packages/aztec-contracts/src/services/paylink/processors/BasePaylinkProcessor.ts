import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FieldLike } from "@aztec/aztec.js/abi"
import { ContractName } from "../../contractService/types.js"
import { PaylinkType } from "../../PaylinkService.js"
import { CommitmentInput, ClaimInput } from "../types.js"

/**
 * Constructor arguments that might be needed by paylink contracts
 */
export interface PaylinkConstructorArgs {
  amount: bigint
  hash: FieldLike
  token: AztecAddress
  from_claimable: bigint
  until_claimable: bigint
  registry_address?: AztecAddress
}

/**
 * Abstract base class for paylink type processors
 * Each paylink type (email, name, twitter) extends this to provide type-specific logic
 */
export abstract class BasePaylinkProcessor {
  /**
   * Compute the commitment hash from input data
   * Each processor implements its own hashing logic based on the commitment type
   * @param input - The input data specific to this paylink type (email, name, username)
   * @returns Promise resolving to the commitment hash as Fr
   */
  abstract computeCommitmentHash(input: CommitmentInput): Promise<FieldLike>

  /**
   * Get the contract name for this paylink type
   * @returns The contract name to use for this paylink
   */
  abstract getContractName(): ContractName

  /**
   * Get the constructor arguments in the correct order for this contract type
   * Different contracts may have different constructor signatures
   * @param args - The paylink constructor parameters
   * @returns Array of arguments in the order expected by the contract constructor
   */
  abstract getConstructorArgs(args: PaylinkConstructorArgs): unknown[]

  /**
   * Prepare claim inputs for the contract claim method
   * Transforms proof data into the format expected by the contract
   * @param proof - The proof data specific to this paylink type
   * @returns Promise resolving to the prepared claim inputs
   */
  abstract prepareClaimInputs(proof: ClaimInput): Promise<unknown>

  /**
   * Get the paylink type identifier
   * @returns The paylink type string
   */
  abstract getPaylinkType(): PaylinkType
}
