import { BasePaylinkProcessor, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js";
import { ContractName } from "@obsidion/contracts";
import { CommitmentInput, ClaimInput, ZkProofClaimInput } from "../types.js";
import { FieldLike } from "@aztec/aztec.js/abi";
/**
 * Processor for email-based paylinks
 * Commits to the hash of the recipient's email address
 */
export declare class EmailPaylinkProcessor extends BasePaylinkProcessor {
    /**
     * Compute email hash using poseidon2
     * @param input - Email string or EmailCommitmentInput
     * @returns The email hash as Fr
     */
    computeCommitmentHash(input: CommitmentInput): Promise<FieldLike>;
    /**
     * Get the paylinkEmail contract name
     */
    getContractName(): ContractName;
    /**
     * Get constructor arguments for paylinkEmail contract
     * Includes registry_address for email verification
     */
    getConstructorArgs(args: PaylinkConstructorArgs): unknown[];
    /**
     * Parse JWT and encode into EncodedJwtInput for the contract.
     * Supports Google (plain string or provider: 'google') and Apple (provider: 'apple' with authorizationCode).
     * @param proof - Raw JWT string (treated as Google), GoogleEmailClaimInput, or AppleEmailClaimInput
     */
    prepareClaimInputs(proof: ClaimInput): Promise<ZkProofClaimInput>;
}
//# sourceMappingURL=EmailPaylinkProcessor.d.ts.map