import { FieldLike } from "@aztec/aztec.js/abi";
import { ContractName } from "@obsidion/contracts";
import { CommitmentInput, ClaimInput } from "../types.js";
import { BasePaylinkProcessor, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js";
/**
 * Processor for direct paylinks — no identity verification.
 * Anyone who holds the link can claim.
 */
export declare class DirectPaylinkProcessor extends BasePaylinkProcessor {
    /**
     * Direct paylinks have no commitment — always returns 0n.
     * The contract internally uses hash=0 for the note.
     */
    computeCommitmentHash(_input: CommitmentInput): Promise<FieldLike>;
    getContractName(): ContractName;
    /**
     * Direct paylink deposit takes only 3 args: amount, from_claimable, until_claimable.
     * No hash parameter — the contract sets hash=0 internally.
     */
    getConstructorArgs(args: PaylinkConstructorArgs): unknown[];
    /**
     * No claim inputs needed — claim() takes zero arguments.
     */
    prepareClaimInputs(_proof: ClaimInput): Promise<null>;
}
//# sourceMappingURL=DirectPaylinkProcessor.d.ts.map