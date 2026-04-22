import { type ProofResult, type CommittedInputs } from "@zkpassport/utils";
import { ContractProofData } from "../services/IdentityRegistryService.js";
type CircuitType = "A" | "B" | "C" | "D";
export type SubCircuitProof = {
    vkey: bigint[];
    proof: bigint[];
    public_inputs: bigint[];
    vkey_hash: bigint;
    commitments: bigint[];
    committed_inputs?: CommittedInputs;
};
/**
 * ZKPassportHelper class provides methods for working with zkPassport proofs
 * and preparing them for use with Aztec contracts.
 */
export declare class ZKPassportHelper {
    private static readonly PROOF_SIZE;
    private static readonly VKEY_SIZE;
    private static readonly CHAIN_ID;
    private static readonly registryClient;
    private static circuitManifest;
    private static validateProofData;
    private static logError;
    private static findProofsByKeywords;
    private static validateProofOrder;
    /**
     * Format all proofs for the smart contract
     * @param proofs - Array of proof results to format
     * @returns Promise resolving to contract proof data or undefined if an error occurs
     */
    static formatProofsForContract(proofs: ProofResult[]): Promise<ContractProofData | undefined>;
    private static logMissingProofs;
    private static formatAllSubCircuits;
    private static validateProofChain;
    private static createContractProofData;
    /**
     * Get verification key for a circuit using name and hash
     * @param proofResult - The proof result containing circuit information
     * @returns Promise resolving to an array of bigints representing the verification key or undefined
     */
    static getCircuitVerificationKey(proofResult: ProofResult): Promise<{
        vkeyFields: bigint[];
        vkeyHash: string;
    } | undefined>;
    private static validateProofResult;
    /**
     * Unified function to format circuit proof data structures
     * @param proofResult - The proof result to format
     * @param circuitType - The type of circuit (A, B, C, or D)
     * @returns Promise resolving to an object containing vkey, proof, and public_inputs
     */
    static formatSubCircuit(proofResult: ProofResult, circuitType: CircuitType): Promise<SubCircuitProof>;
    /**
     * Format a name into MRZ format and generate disclosed bytes with mask
     * @param firstName - First name to encode
     * @param lastName - Last name to encode
     * @param idType - Type of ID document (passport or id_card)
     * @returns Object containing disclosedBytes, discloseMask, and formatted name
     */
    static formatName(firstName: string, lastName: string, idType?: "passport" | "id_card"): {
        disclosedBytes: number[];
        discloseMask: number[];
        formattedName: string;
    };
    private static proofToBigIntArray;
    private static extractCommitments;
    static base64ToUint8Array(base64: string): Uint8Array;
}
export declare class CompressedProofHelper {
    /**
     * @param proof - Single ProofResult from compressed fixture
     * @returns Promise resolving to SubCircuitProof with the formatted proof data
     */
    static formatCompressedProofForContract(proof: ProofResult): Promise<SubCircuitProof | undefined>;
}
export {};
//# sourceMappingURL=ZkPassportHelper.d.ts.map