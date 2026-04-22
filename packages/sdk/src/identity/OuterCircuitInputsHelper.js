import { getProofData, getNumberOfPublicInputs, ultraVkToFields, getCircuitMerkleProof, getOuterCircuitInputs, } from "@zkpassport/utils";
import { RegistryClient } from "@zkpassport/registry";
import { computeMerkleProof } from "@zkpassport/utils";
const ZKPASSPORT_CONFIG = {
    CHAIN_ID: 11155111,
};
/**
 * OuterCircuitInputsHelper generates outer circuit inputs without using cloud prover
 * These inputs can be used to verify the outer proof locally in Aztec contracts
 */
export class OuterCircuitInputsHelper {
    static registryClient = new RegistryClient({
        chainId: ZKPASSPORT_CONFIG.CHAIN_ID,
    });
    /**
     * Prepares outer circuit inputs for a single disclosure proof
     * @param baseSubproofs - Array of 3 base proofs (A: DSC, B: ID Data, C: Integrity)
     * @param disclosureProof - The disclosure proof (D)
     * @returns Outer circuit inputs ready for contract verification
     */
    static async prepareOuterCircuitInputs(baseSubproofs, disclosureProof) {
        if (baseSubproofs.length !== 3) {
            throw new Error(`Expected 3 base subproofs (DSC, ID Data, Integrity), got ${baseSubproofs.length}`);
        }
        // Get circuit manifest from the first proof version
        const circuitManifest = await this.registryClient.getCircuitManifest(undefined, {
            version: baseSubproofs[0]?.version,
        });
        // Find each proof type by name
        const cscToDscProof = baseSubproofs.find((x) => x.name?.toLowerCase().includes("sig_check_dsc"));
        const dscToIdProof = baseSubproofs.find((x) => x.name?.toLowerCase().includes("sig_check_id_data"));
        const integrityProof = baseSubproofs.find((x) => x.name?.toLowerCase().includes("integrity"));
        if (!cscToDscProof || !dscToIdProof || !integrityProof) {
            throw new Error("Missing required proof types in baseSubproofs array");
        }
        // Prepare each outer circuit proof using the circuit name from the proof
        const cscToDscOuterCircuitProof = await this.prepareOuterCircuitProof(cscToDscProof, await this.getCircuitByName(cscToDscProof.name, circuitManifest), circuitManifest);
        const dscToIdOuterCircuitProof = await this.prepareOuterCircuitProof(dscToIdProof, await this.getCircuitByName(dscToIdProof.name, circuitManifest), circuitManifest);
        const integrityCheckOuterCircuitProof = await this.prepareOuterCircuitProof(integrityProof, await this.getCircuitByName(integrityProof.name, circuitManifest), circuitManifest);
        const disclosureOuterCircuitProof = await this.prepareOuterCircuitProof(disclosureProof, await this.getCircuitByName(disclosureProof.name, circuitManifest), circuitManifest);
        // Generate outer circuit inputs using zkpassport/utils
        const outerCircuitInputs = await getOuterCircuitInputs(cscToDscOuterCircuitProof, dscToIdOuterCircuitProof, integrityCheckOuterCircuitProof, [disclosureOuterCircuitProof], // Array of disclosure proofs
        circuitManifest.root);
        console.log("outerCircuitInputs: ", outerCircuitInputs.disclosure_proofs[0]?.public_inputs ?? []);
        // Extract disclosure_proof from the array returned by getOuterCircuitInputs
        const { disclosure_proofs, ...rest } = outerCircuitInputs;
        // Use the first disclosure proof from getOuterCircuitInputs (which has correct 2 public inputs)
        // The hex strings from getOuterCircuitInputs are already valid FieldLike values
        return {
            ...rest,
            disclosure_proof: disclosure_proofs[0],
        };
    }
    /**
     * Prepares outer circuit inputs for multiple disclosure proofs
     */
    static async prepareOuterCircuitInputsWithMultipleDisclosures(baseSubproofs, disclosureProof) {
        // Validate we have the 3 base proofs (excluding disclosure)
        const baseProofsOnly = baseSubproofs.filter((p) => !p.name?.toLowerCase().includes("disclose"));
        if (baseProofsOnly.length !== 3) {
            throw new Error(`Expected 3 base proofs (DSC, ID Data, Integrity), got ${baseProofsOnly.length}`);
        }
        // Get circuit manifest
        const circuitManifest = await this.registryClient.getCircuitManifest(undefined, {
            version: baseSubproofs[0]?.version,
        });
        // Find each base proof type
        const cscToDscProof = baseProofsOnly.find((x) => x.name?.toLowerCase().includes("sig_check_dsc"));
        const dscToIdProof = baseProofsOnly.find((x) => x.name?.toLowerCase().includes("sig_check_id_data"));
        const integrityProof = baseProofsOnly.find((x) => x.name?.toLowerCase().includes("integrity"));
        if (!cscToDscProof || !dscToIdProof || !integrityProof) {
            throw new Error("Missing required base proof types");
        }
        // Prepare base outer circuit proofs using circuit names from proofs
        const cscToDscOuterCircuitProof = await this.prepareOuterCircuitProof(cscToDscProof, await this.getCircuitByName(cscToDscProof.name, circuitManifest), circuitManifest);
        const dscToIdOuterCircuitProof = await this.prepareOuterCircuitProof(dscToIdProof, await this.getCircuitByName(dscToIdProof.name, circuitManifest), circuitManifest);
        const integrityCheckOuterCircuitProof = await this.prepareOuterCircuitProof(integrityProof, await this.getCircuitByName(integrityProof.name, circuitManifest), circuitManifest);
        // Prepare all disclosure proofs
        const circuit = await this.getCircuitByName(disclosureProof.name, circuitManifest);
        const disclosureOuterCircuitProof = await this.prepareOuterCircuitProof(disclosureProof, circuit, circuitManifest);
        // Generate outer circuit inputs
        const outerCircuitInputs = await getOuterCircuitInputs(cscToDscOuterCircuitProof, dscToIdOuterCircuitProof, integrityCheckOuterCircuitProof, [disclosureOuterCircuitProof], // getOuterCircuitInputs expects an array
        circuitManifest.root);
        // Transform disclosure_proofs array to singular disclosure_proof to match Noir contract
        const { disclosure_proofs, ...rest } = outerCircuitInputs;
        // The hex strings from getOuterCircuitInputs are already valid FieldLike values
        const transformedInputs = {
            ...rest,
            disclosure_proof: this.transformOuterCircuitProofToInput(disclosureOuterCircuitProof),
        };
        return {
            inputs: transformedInputs,
        };
    }
    /**
     * Prepares a single outer circuit proof
     */
    static async prepareOuterCircuitProof(subproof, circuit, circuitManifest) {
        const proofData = await this.safeGetProofData(subproof);
        const { index, path } = await this.safeGetCircuitMerkleProof(subproof.vkeyHash, circuitManifest);
        return {
            proof: proofData.proof.map((x) => `0x${x}`),
            keyHash: subproof.vkeyHash,
            vkey: ultraVkToFields(Buffer.from(circuit.vkey ?? "", "base64")),
            publicInputs: proofData.publicInputs,
            treeHashPath: path,
            treeIndex: `0x${index.toString(16)}`,
        };
    }
    /**
     * Safely get proof data with error handling
     */
    static async safeGetProofData(subproof) {
        try {
            const proofData = getProofData(subproof.proof, getNumberOfPublicInputs(subproof.name));
            return proofData;
        }
        catch (error) {
            throw new Error(`Failed to get proof data for ${subproof.name}: ${error}`);
        }
    }
    /**
     * Safely get circuit merkle proof with error handling
     */
    static async safeGetCircuitMerkleProof(vkeyHash, circuitManifest) {
        try {
            const { index, path } = await getCircuitMerkleProof(vkeyHash, circuitManifest, computeMerkleProof);
            return { index, path };
        }
        catch (error) {
            throw new Error(`Failed to generate merkle proof for vkey ${vkeyHash}: ${error}`);
        }
    }
    /**
     * Get circuit by name from the manifest
     * The circuit name comes from the proof itself
     */
    static async getCircuitByName(circuitName, manifest) {
        const circuit = await this.registryClient.getPackagedCircuit(circuitName, manifest);
        if (!circuit) {
            throw new Error(`Circuit not found: ${circuitName}`);
        }
        return circuit;
    }
    /**
     * Transforms OuterCircuitProof (camelCase) to OuterCircuitProofInput (snake_case)
     * to match the Noir contract structure
     * Note: Hex strings from getOuterCircuitInputs are valid FieldLike values
     */
    static transformOuterCircuitProofToInput(proof) {
        return {
            proof: proof.proof, // lmao this is gross
            vkey: proof.vkey,
            public_inputs: proof.publicInputs,
            key_hash: proof.keyHash,
            tree_hash_path: proof.treeHashPath,
            tree_index: proof.treeIndex,
        };
    }
}
//# sourceMappingURL=OuterCircuitInputsHelper.js.map