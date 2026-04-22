import { BasePaylinkProcessor, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js";
import { ContractName } from "@obsidion/contracts";
import { CommitmentInput, ClaimInput } from "../types.js";
import { FieldLike } from "@aztec/aztec.js/abi";
import { OuterCircuitInputs } from "../../../identity/OuterCircuitInputsHelper.js";
/**
 * Processor for name-based paylinks using zkPassport
 * Commits to the zkPassport parameter commitment (name hash)
 */
export declare class NamePaylinkProcessor extends BasePaylinkProcessor {
    /**
     * Compute name hash using zkPassport parameter commitment
     * @param input - Name commitment input (firstName and lastName)
     * @returns The name hash as Fr
     */
    computeCommitmentHash(input: CommitmentInput): Promise<FieldLike>;
    /**
     * Get the paylinkZKPName contract name
     */
    getContractName(): ContractName;
    /**
     * Get constructor arguments for paylinkZKPName contract (deposit initializer)
     * Token is hardcoded in the contract — not passed as a constructor arg.
     */
    getConstructorArgs(args: PaylinkConstructorArgs): unknown[];
    /**
     * Parse raw zkPassport proof bundle into OuterCircuitInputs for PaylinkZKPName.
     * @param proof - Raw proof bundle { proof_a, proof_b, proof_c, proof_d }
     */
    prepareClaimInputs(proof: ClaimInput): Promise<OuterCircuitInputs>;
}
//# sourceMappingURL=NamePaylinkProcessor.d.ts.map