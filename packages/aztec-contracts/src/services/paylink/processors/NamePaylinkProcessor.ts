import { Fr } from "@aztec/aztec.js/fields"
import { BasePaylinkProcessor, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js"
import { ContractName } from "../../contractService/types.js"
import { DEFAULT_CONTRACTS } from "../../contractService/constants.js"
import { PaylinkType } from "../../PaylinkService.js"
import { CommitmentInput, NameCommitmentInput, ClaimInput, NameClaimInput } from "../types.js"
import { ZKPassportHelper } from "../../../identity/ZkPassportHelper.js"
import { getDiscloseParameterCommitment } from "@zkpassport/utils"
import { FieldLike } from "@aztec/aztec.js/abi"
import {
  OuterCircuitInputs,
  OuterCircuitInputsHelper,
} from "../../../identity/OuterCircuitInputsHelper.js"
import { type ProofResult } from "@zkpassport/utils"

/**
 * Processor for name-based paylinks using zkPassport
 * Commits to the zkPassport parameter commitment (name hash)
 */
export class NamePaylinkProcessor extends BasePaylinkProcessor {
  /**
   * Compute name hash using zkPassport parameter commitment
   * @param input - Name commitment input (firstName and lastName)
   * @returns The name hash as Fr
   */
  async computeCommitmentHash(input: CommitmentInput): Promise<FieldLike> {
    const nameInput = input as NameCommitmentInput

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
   * Get constructor arguments for zkpEscrow contract
   * Includes registry_address for identity verification
   */
  getConstructorArgs(args: PaylinkConstructorArgs): unknown[] {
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
    const baseSubproofs = [bundle.proof_a, bundle.proof_b, bundle.proof_c] as ProofResult[]
    const disclosureProof = bundle.proof_d as ProofResult
    return OuterCircuitInputsHelper.prepareOuterCircuitInputs(baseSubproofs, disclosureProof)
  }

  /**
   * Get paylink type
   */
  getPaylinkType(): PaylinkType {
    return "zkp_name"
  }
}
