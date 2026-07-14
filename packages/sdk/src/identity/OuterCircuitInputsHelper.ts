import {
  PackagedCircuit,
  CircuitManifest,
  ProofResult,
  OuterCircuitProof,
  getProofData,
  getNumberOfPublicInputs,
  ultraVkToFields,
  getCircuitMerkleProof,
  getOuterCircuitInputs,
  ProofData,
} from "@zkpassport/utils"
import { RegistryClient } from "@zkpassport/registry"
import { computeMerkleProof } from "@zkpassport/utils"
import { FieldLike } from "@aztec/aztec.js/abi"
import { L1_CHAIN_ID } from "@obsidion/core/constants"

const ZKPASSPORT_CONFIG = {
  CHAIN_ID: L1_CHAIN_ID.SEPOLIA,
} as const

/**
 * Structure of a single proof in the outer circuit inputs
 * Matches the Noir proof structs (CSCtoDSCProof, DSCtoIDDataProof, etc.)
 */
export type OuterCircuitProofInput = {
  proof: FieldLike[]
  vkey: FieldLike[]
  public_inputs: FieldLike[]
  key_hash: FieldLike
  tree_hash_path: FieldLike[]
  tree_index: FieldLike
}

/**
 * Complete outer circuit inputs structure
 * These inputs are ready to be passed to an Aztec contract for verification
 */
export type OuterCircuitInputs = {
  csc_to_dsc_proof: OuterCircuitProofInput
  dsc_to_id_data_proof: OuterCircuitProofInput
  integrity_check_proof: OuterCircuitProofInput
  disclosure_proof: OuterCircuitProofInput // Singular to match Noir contract
  current_date: number | bigint // u64 in Noir
  param_commitments: FieldLike[]
  service_scope: FieldLike
  service_subscope: FieldLike
  nullifier_type: FieldLike
  scoped_nullifier: FieldLike
  certificate_registry_root: FieldLike
  circuit_registry_root: FieldLike
}

/**
 * OuterCircuitInputsHelper generates outer circuit inputs without using cloud prover
 * These inputs can be used to verify the outer proof locally in Aztec contracts
 */
export class OuterCircuitInputsHelper {
  private static readonly registryClient = new RegistryClient({
    chainId: ZKPASSPORT_CONFIG.CHAIN_ID,
  })

  /**
   * Prepares outer circuit inputs for a single disclosure proof
   * @param baseSubproofs - Array of 3 base proofs (A: DSC, B: ID Data, C: Integrity)
   * @param disclosureProof - The disclosure proof (D)
   * @returns Outer circuit inputs ready for contract verification
   */
  public static async prepareOuterCircuitInputs(
    baseSubproofs: ProofResult[],
    disclosureProof: ProofResult,
  ): Promise<OuterCircuitInputs> {
    if (baseSubproofs.length !== 3) {
      throw new Error(
        `Expected 3 base subproofs (DSC, ID Data, Integrity), got ${baseSubproofs.length}`,
      )
    }

    // Get circuit manifest from the first proof version
    const circuitManifest = await this.registryClient.getCircuitManifest(undefined, {
      version: baseSubproofs[0]?.version,
    })

    // Find each proof type by name
    const cscToDscProof = baseSubproofs.find((x) => x.name?.toLowerCase().includes("sig_check_dsc"))
    const dscToIdProof = baseSubproofs.find((x) =>
      x.name?.toLowerCase().includes("sig_check_id_data"),
    )
    const integrityProof = baseSubproofs.find((x) => x.name?.toLowerCase().includes("integrity"))

    if (!cscToDscProof || !dscToIdProof || !integrityProof) {
      throw new Error("Missing required proof types in baseSubproofs array")
    }

    // Prepare each outer circuit proof using the circuit name from the proof
    const cscToDscOuterCircuitProof = await this.prepareOuterCircuitProof(
      cscToDscProof,
      await this.getCircuitByName(cscToDscProof.name!, circuitManifest),
      circuitManifest,
    )

    const dscToIdOuterCircuitProof = await this.prepareOuterCircuitProof(
      dscToIdProof,
      await this.getCircuitByName(dscToIdProof.name!, circuitManifest),
      circuitManifest,
    )

    const integrityCheckOuterCircuitProof = await this.prepareOuterCircuitProof(
      integrityProof,
      await this.getCircuitByName(integrityProof.name!, circuitManifest),
      circuitManifest,
    )

    const disclosureOuterCircuitProof = await this.prepareOuterCircuitProof(
      disclosureProof,
      await this.getCircuitByName(disclosureProof.name!, circuitManifest),
      circuitManifest,
    )

    // Generate outer circuit inputs using zkpassport/utils
    const outerCircuitInputs = await getOuterCircuitInputs(
      cscToDscOuterCircuitProof,
      dscToIdOuterCircuitProof,
      integrityCheckOuterCircuitProof,
      [disclosureOuterCircuitProof], // Array of disclosure proofs
      circuitManifest.root,
    )

    console.log(
      "outerCircuitInputs: ",
      outerCircuitInputs.disclosure_proofs[0]?.public_inputs ?? [],
    )

    // Extract disclosure_proof from the array returned by getOuterCircuitInputs
    const { disclosure_proofs, ...rest } = outerCircuitInputs

    // Use the first disclosure proof from getOuterCircuitInputs (which has correct 2 public inputs)
    // The hex strings from getOuterCircuitInputs are already valid FieldLike values
    return {
      ...rest,
      disclosure_proof: disclosure_proofs[0],
    } as unknown as OuterCircuitInputs
  }

  /**
   * Prepares outer circuit inputs for multiple disclosure proofs
   */
  public static async prepareOuterCircuitInputsWithMultipleDisclosures(
    baseSubproofs: ProofResult[],
    disclosureProof: ProofResult,
  ): Promise<{ inputs: OuterCircuitInputs }> {
    // Validate we have the 3 base proofs (excluding disclosure)
    const baseProofsOnly = baseSubproofs.filter((p) => !p.name?.toLowerCase().includes("disclose"))
    if (baseProofsOnly.length !== 3) {
      throw new Error(
        `Expected 3 base proofs (DSC, ID Data, Integrity), got ${baseProofsOnly.length}`,
      )
    }

    // Get circuit manifest
    const circuitManifest = await this.registryClient.getCircuitManifest(undefined, {
      version: baseSubproofs[0]?.version,
    })

    // Find each base proof type
    const cscToDscProof = baseProofsOnly.find((x) =>
      x.name?.toLowerCase().includes("sig_check_dsc"),
    )
    const dscToIdProof = baseProofsOnly.find((x) =>
      x.name?.toLowerCase().includes("sig_check_id_data"),
    )
    const integrityProof = baseProofsOnly.find((x) => x.name?.toLowerCase().includes("integrity"))

    if (!cscToDscProof || !dscToIdProof || !integrityProof) {
      throw new Error("Missing required base proof types")
    }

    // Prepare base outer circuit proofs using circuit names from proofs
    const cscToDscOuterCircuitProof = await this.prepareOuterCircuitProof(
      cscToDscProof,
      await this.getCircuitByName(cscToDscProof.name!, circuitManifest),
      circuitManifest,
    )

    const dscToIdOuterCircuitProof = await this.prepareOuterCircuitProof(
      dscToIdProof,
      await this.getCircuitByName(dscToIdProof.name!, circuitManifest),
      circuitManifest,
    )

    const integrityCheckOuterCircuitProof = await this.prepareOuterCircuitProof(
      integrityProof,
      await this.getCircuitByName(integrityProof.name!, circuitManifest),
      circuitManifest,
    )

    // Prepare all disclosure proofs
    const circuit = await this.getCircuitByName(disclosureProof.name!, circuitManifest)
    const disclosureOuterCircuitProof = await this.prepareOuterCircuitProof(
      disclosureProof,
      circuit,
      circuitManifest,
    )

    // Generate outer circuit inputs
    const outerCircuitInputs = await getOuterCircuitInputs(
      cscToDscOuterCircuitProof,
      dscToIdOuterCircuitProof,
      integrityCheckOuterCircuitProof,
      [disclosureOuterCircuitProof], // getOuterCircuitInputs expects an array
      circuitManifest.root,
    )

    // Transform disclosure_proofs array to singular disclosure_proof to match Noir contract
    const { disclosure_proofs, ...rest } = outerCircuitInputs
    // The hex strings from getOuterCircuitInputs are already valid FieldLike values
    const transformedInputs = {
      ...rest,
      disclosure_proof: this.transformOuterCircuitProofToInput(disclosureOuterCircuitProof),
    } as unknown as OuterCircuitInputs

    return {
      inputs: transformedInputs,
    }
  }

  /**
   * Prepares a single outer circuit proof
   */
  private static async prepareOuterCircuitProof(
    subproof: ProofResult,
    circuit: PackagedCircuit,
    circuitManifest: CircuitManifest,
  ): Promise<OuterCircuitProof> {
    const proofData = await this.safeGetProofData(subproof)

    const { index, path } = await this.safeGetCircuitMerkleProof(
      subproof.vkeyHash as string,
      circuitManifest,
    )

    return {
      proof: proofData.proof.map((x) => `0x${x}`),
      keyHash: subproof.vkeyHash as unknown as string,
      vkey: ultraVkToFields(Buffer.from(circuit.vkey ?? "", "base64")),
      publicInputs: proofData.publicInputs,
      treeHashPath: path,
      treeIndex: `0x${index.toString(16)}`,
    }
  }

  /**
   * Safely get proof data with error handling
   */
  private static async safeGetProofData(subproof: ProofResult): Promise<ProofData> {
    try {
      const proofData = getProofData(
        subproof.proof as string,
        getNumberOfPublicInputs(subproof.name as string),
      )
      return proofData
    } catch (error) {
      throw new Error(`Failed to get proof data for ${subproof.name}: ${error}`)
    }
  }

  /**
   * Safely get circuit merkle proof with error handling
   */
  private static async safeGetCircuitMerkleProof(
    vkeyHash: string,
    circuitManifest: CircuitManifest,
  ): Promise<{ index: number; path: string[] }> {
    try {
      const { index, path } = await getCircuitMerkleProof(
        vkeyHash,
        circuitManifest,
        computeMerkleProof,
      )
      return { index, path }
    } catch (error) {
      throw new Error(`Failed to generate merkle proof for vkey ${vkeyHash}: ${error}`)
    }
  }

  /**
   * Get circuit by name from the manifest
   * The circuit name comes from the proof itself
   */
  private static async getCircuitByName(
    circuitName: string,
    manifest: CircuitManifest,
  ): Promise<PackagedCircuit> {
    const circuit = await this.registryClient.getPackagedCircuit(circuitName, manifest)
    if (!circuit) {
      throw new Error(`Circuit not found: ${circuitName}`)
    }
    return circuit
  }

  /**
   * Transforms OuterCircuitProof (camelCase) to OuterCircuitProofInput (snake_case)
   * to match the Noir contract structure
   * Note: Hex strings from getOuterCircuitInputs are valid FieldLike values
   */
  private static transformOuterCircuitProofToInput(
    proof: OuterCircuitProof,
  ): OuterCircuitProofInput {
    return {
      proof: proof.proof as unknown as FieldLike[], // lmao this is gross
      vkey: proof.vkey as unknown as FieldLike[],
      public_inputs: proof.publicInputs as unknown as FieldLike[],
      key_hash: proof.keyHash as unknown as FieldLike,
      tree_hash_path: proof.treeHashPath as unknown as FieldLike[],
      tree_index: proof.treeIndex as unknown as FieldLike,
    }
  }
}
