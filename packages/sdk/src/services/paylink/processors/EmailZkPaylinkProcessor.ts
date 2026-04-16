import { BasePaylinkProcessor, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js"
import { ContractName, DEFAULT_CONTRACTS } from "@obsidion/contracts"
import {
  CommitmentInput,
  EmailCommitmentInput,
  ClaimInput,
  isZkProofClaimInput,
  type ZkProofClaimInput,
} from "../types.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  bytesToFields,
  EMAIL_LEN,
  stringToFixedByteArray,
} from "../../../email/utils.js"
import { FieldLike } from "@aztec/aztec.js/abi"
import assert from "assert"

export type { ZkProofClaimInput }

export class EmailZkPaylinkProcessor extends BasePaylinkProcessor {
  async computeCommitmentHash(input: CommitmentInput): Promise<FieldLike> {
    const email = typeof input === "string" ? input : (input as EmailCommitmentInput)?.email

    assert(typeof email === "string", "Email must be a string")
    assert(email.trim().length > 0, "Email must not be empty")
    assert(email.includes("@"), "Email must be valid")

    const emailByteLength = new TextEncoder().encode(email).length
    assert(emailByteLength <= EMAIL_LEN, `Email exceeds ${EMAIL_LEN} byte limit`)

    const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
    const emailFields = bytesToFields(emailBytes)
    return poseidon2Hash(emailFields)
  }

  getContractName(): ContractName {
    return DEFAULT_CONTRACTS.paylinkEmailZk
  }

  getConstructorArgs(args: PaylinkConstructorArgs): unknown[] {
    return [args.amount, args.hash, args.from_claimable, args.until_claimable]
  }

  async prepareClaimInputs(proof: ClaimInput): Promise<ZkProofClaimInput> {
    assert(isZkProofClaimInput(proof), "zkProof is required for email ZK claim")
    const input = proof
    assert(input.zkProof.vkey?.length === 115, "vkey must have 115 fields")
    assert(input.zkProof.proof?.length === 500, "proof must have 500 fields")
    assert(input.zkProof.public_inputs?.length === 6, "public_inputs must have 6 entries")
    return input
  }
}
