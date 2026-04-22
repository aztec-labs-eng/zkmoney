import { ProofResult } from "@zkpassport/utils";
import { FieldLike } from "@aztec/aztec.js/abi";
/**
 * Structure of a single proof in the outer circuit inputs
 * Matches the Noir proof structs (CSCtoDSCProof, DSCtoIDDataProof, etc.)
 */
export type OuterCircuitProofInput = {
    proof: FieldLike[];
    vkey: FieldLike[];
    public_inputs: FieldLike[];
    key_hash: FieldLike;
    tree_hash_path: FieldLike[];
    tree_index: FieldLike;
};
/**
 * Complete outer circuit inputs structure
 * These inputs are ready to be passed to an Aztec contract for verification
 */
export type OuterCircuitInputs = {
    csc_to_dsc_proof: OuterCircuitProofInput;
    dsc_to_id_data_proof: OuterCircuitProofInput;
    integrity_check_proof: OuterCircuitProofInput;
    disclosure_proof: OuterCircuitProofInput;
    current_date: number | bigint;
    param_commitments: FieldLike[];
    service_scope: FieldLike;
    service_subscope: FieldLike;
    nullifier_type: FieldLike;
    scoped_nullifier: FieldLike;
    certificate_registry_root: FieldLike;
    circuit_registry_root: FieldLike;
};
/**
 * OuterCircuitInputsHelper generates outer circuit inputs without using cloud prover
 * These inputs can be used to verify the outer proof locally in Aztec contracts
 */
export declare class OuterCircuitInputsHelper {
    private static readonly registryClient;
    /**
     * Prepares outer circuit inputs for a single disclosure proof
     * @param baseSubproofs - Array of 3 base proofs (A: DSC, B: ID Data, C: Integrity)
     * @param disclosureProof - The disclosure proof (D)
     * @returns Outer circuit inputs ready for contract verification
     */
    static prepareOuterCircuitInputs(baseSubproofs: ProofResult[], disclosureProof: ProofResult): Promise<OuterCircuitInputs>;
    /**
     * Prepares outer circuit inputs for multiple disclosure proofs
     */
    static prepareOuterCircuitInputsWithMultipleDisclosures(baseSubproofs: ProofResult[], disclosureProof: ProofResult): Promise<{
        inputs: OuterCircuitInputs;
    }>;
    /**
     * Prepares a single outer circuit proof
     */
    private static prepareOuterCircuitProof;
    /**
     * Safely get proof data with error handling
     */
    private static safeGetProofData;
    /**
     * Safely get circuit merkle proof with error handling
     */
    private static safeGetCircuitMerkleProof;
    /**
     * Get circuit by name from the manifest
     * The circuit name comes from the proof itself
     */
    private static getCircuitByName;
    /**
     * Transforms OuterCircuitProof (camelCase) to OuterCircuitProofInput (snake_case)
     * to match the Noir contract structure
     * Note: Hex strings from getOuterCircuitInputs are valid FieldLike values
     */
    private static transformOuterCircuitProofToInput;
}
//# sourceMappingURL=OuterCircuitInputsHelper.d.ts.map