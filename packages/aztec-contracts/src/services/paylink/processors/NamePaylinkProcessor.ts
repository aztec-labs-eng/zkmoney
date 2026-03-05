import { BasePaylinkProcessor, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js"
import { ContractName } from "../../contractService/types.js"
import { DEFAULT_CONTRACTS } from "../../contractService/constants.js"
import { CommitmentInput, NameCommitmentInput, ClaimInput, NameClaimInput } from "../types.js"
import { ZKPassportHelper } from "../../../identity/ZkPassportHelper.js"
import { getDiscloseParameterCommitment } from "@zkpassport/utils"
import { FieldLike } from "@aztec/aztec.js/abi"
import {
  OuterCircuitInputs,
  OuterCircuitInputsHelper,
} from "../../../identity/OuterCircuitInputsHelper.js"
import { type ProofResult } from "@zkpassport/utils"
import assert from "assert"

/**
 * Processor for name-based paylinks using zkPassport
 * Commits to the zkPassport parameter commitment (name hash)
 */
export class NamePaylinkProcessor extends BasePaylinkProcessor {
  // TODO: This could be an issue for double barel names and all that jazz
  /**
   * Compute name hash using zkPassport parameter commitment
   * @param input - Name commitment input (firstName and lastName)
   * @returns The name hash as Fr
   */
  async computeCommitmentHash(input: CommitmentInput): Promise<FieldLike> {
    // Validate input is an object with firstName and lastName
    assert(
      input && typeof input === "object" && !Array.isArray(input),
      "Name input must be an object",
    )

    const nameInput = input as NameCommitmentInput

    // Validate firstName and lastName are strings
    assert(typeof nameInput.firstName === "string", "firstName must be a string")
    assert(typeof nameInput.lastName === "string", "lastName must be a string")
    assert(nameInput.firstName.trim().length > 0, "firstName must not be empty")
    assert(nameInput.lastName.trim().length > 0, "lastName must not be empty")

    // Format name and calculate parameter commitment
    const nameData = ZKPassportHelper.formatName(nameInput.firstName, nameInput.lastName)
    const paramCommitment = await getDiscloseParameterCommitment(
      nameData.discloseMask,
      nameData.disclosedBytes,
    )

    return paramCommitment
  }

  /**
   * Get the zkpEscrow contract name
   */
  getContractName(): ContractName {
    return DEFAULT_CONTRACTS.zkpEscrow
  }

  /**
   * Get the L1 contract name for name paylinks (not supported)
   */
  getL1ContractName(): ContractName {
    throw new Error("L1 not supported for name paylinks")
  }

  /**
   * Get constructor arguments for zkpEscrow contract
   * Includes registry_address for identity verification
   */
  getConstructorArgs(args: PaylinkConstructorArgs): unknown[] {
    // Name paylinks require registry_address for identity verification
    assert(
      args.registry_address !== undefined && args.registry_address !== null,
      "registry_address is required for name paylinks"
    )

    return [
      args.amount,
      args.hash,
      args.token,
      args.registry_address, // Identity registry is required
      args.from_claimable,
      args.until_claimable,
    ]
  }

  /**
   * Parse raw zkPassport proof bundle into OuterCircuitInputs for ZKPEscrowService.
   * @param proof - Raw proof bundle { proof_a, proof_b, proof_c, proof_d }
   */
  async prepareClaimInputs(proof: ClaimInput): Promise<OuterCircuitInputs> {
    const bundle = proof as NameClaimInput
    const baseSubproofs = [bundle.proof_a, bundle.proof_b, bundle.proof_c]
    const disclosureProof = bundle.proof_d
    return OuterCircuitInputsHelper.prepareOuterCircuitInputs(baseSubproofs, disclosureProof)
  }
}
