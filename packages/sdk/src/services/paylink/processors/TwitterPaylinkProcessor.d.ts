import { Fr } from "@aztec/aztec.js/fields";
import { BasePaylinkProcessor, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js";
import { ContractName } from "@obsidion/contracts";
import { CommitmentInput, ClaimInput } from "../types.js";
import { ParsedHashingData } from "../../../twitter/att_verifier_parsing/src/index.js";
/**
 * Processor for Twitter-based paylinks using zkTLS
 * Commits to the SHA-256 hash of the Twitter username
 */
export declare class TwitterPaylinkProcessor extends BasePaylinkProcessor {
    /**
     * Compute Twitter username hash using SHA-256
     * The username is hashed as it appears in the Twitter API response (quoted string)
     * @param input - Twitter username string or TwitterCommitmentInput
     * @returns The username hash as Fr
     */
    computeCommitmentHash(input: CommitmentInput): Promise<Fr>;
    /**
     * Get the paylinkTwitter contract name
     */
    getContractName(): ContractName;
    /**
     * Get constructor arguments for paylinkTwitter contract (deposit initializer)
     * Token is hardcoded in the contract — not passed as a constructor arg.
     */
    getConstructorArgs(args: PaylinkConstructorArgs): unknown[];
    /**
     * Parse raw AttestationFile into ParsedHashingData for TwitterZKTLSService.
     * @param proof - Raw AttestationFile from the zkTLS provider
     */
    prepareClaimInputs(proof: ClaimInput): Promise<ParsedHashingData>;
}
//# sourceMappingURL=TwitterPaylinkProcessor.d.ts.map