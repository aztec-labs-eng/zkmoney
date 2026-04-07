import { FieldLike } from "@aztec/aztec.js/abi"
import { ContractName } from "../../contractService/types.js"
import { DEFAULT_CONTRACTS } from "../../contractService/constants.js"
import { CommitmentInput, ClaimInput } from "../types.js"
import { BasePaylinkProcessor, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js"

/**
 * Processor for direct paylinks — no identity verification.
 * Anyone who holds the link can claim.
 */
export class DirectPaylinkProcessor extends BasePaylinkProcessor {
  /**
   * Direct paylinks have no commitment — always returns 0n.
   * The contract internally uses hash=0 for the note.
   */
  async computeCommitmentHash(_input: CommitmentInput): Promise<FieldLike> {
    return 0n
  }

  getContractName(): ContractName {
    return DEFAULT_CONTRACTS.paylinkDirect
  }

  /**
   * Direct paylink deposit takes only 3 args: amount, from_claimable, until_claimable.
   * No hash parameter — the contract sets hash=0 internally.
   */
  getConstructorArgs(args: PaylinkConstructorArgs): unknown[] {
    return [args.amount, args.from_claimable, args.until_claimable]
  }

  /**
   * No claim inputs needed — claim() takes zero arguments.
   */
  async prepareClaimInputs(_proof: ClaimInput): Promise<null> {
    return null
  }
}
