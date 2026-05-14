import {
  type ProofResult,
  type CommittedInputs,
  getProofData,
  getCommitmentFromDSCProof,
  getMerkleRootFromDSCProof,
  getCommitmentInFromIDDataProof,
  getCommitmentOutFromIDDataProof,
  getNullifierFromDisclosureProof,
  getCommitmentInFromIntegrityProof,
  getCommitmentOutFromIntegrityProof,
  getCommitmentInFromDisclosureProof,
  ultraVkToFields,
  getNumberOfPublicInputs,
  CircuitManifest,
} from "@zkpassport/utils"
import { ContractProofData } from "../services/IdentityRegistryService.js"
import { RegistryClient } from "@zkpassport/registry"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import { assert } from "ts-essentials"

const ZKPASSPORT_CONFIG = {
  PROOF_SIZE: 508,
  VKEY_SIZE: 115,
  CHAIN_ID: L1_CHAIN_ID.SEPOLIA,
  PROOF_KEYWORDS: {
    A: "dsc", // Document Signer Certificate check
    B: "id_data", // ID Data check
    C: "integrity", // Integrity check
    D: "disclose", // Disclosure check
  },
  PUBLIC_INPUT_SIZES: {
    input_a: 2,
    input_b: 2,
    input_c: 3,
    input_d: 5,
    compressed: 9,
  },
} as const

type CircuitType = "A" | "B" | "C" | "D"

export type SubCircuitProof = {
  vkey: bigint[]
  proof: bigint[]
  public_inputs: bigint[]
  vkey_hash: bigint
  commitments: bigint[]
  committed_inputs?: CommittedInputs
}

/**
 * ZKPassportHelper class provides methods for working with zkPassport proofs
 * and preparing them for use with Aztec contracts.
 */
export class ZKPassportHelper {
  private static readonly PROOF_SIZE = ZKPASSPORT_CONFIG.PROOF_SIZE
  private static readonly VKEY_SIZE = ZKPASSPORT_CONFIG.VKEY_SIZE
  private static readonly CHAIN_ID = ZKPASSPORT_CONFIG.CHAIN_ID
  private static readonly registryClient = new RegistryClient({
    chainId: ZKPASSPORT_CONFIG.CHAIN_ID,
  })
  private static circuitManifest: CircuitManifest

  private static validateProofData(
    vkey: bigint[],
    formattedProofData: bigint[],
    publicInputs: bigint[],
    commitments: bigint[],
    circuitType: CircuitType,
  ): void {
    if (vkey.length !== this.VKEY_SIZE) {
      throw new Error(
        `Invalid vkey size for circuit ${circuitType}: expected ${this.VKEY_SIZE}, got ${vkey.length}`,
      )
    }
    if (formattedProofData.length !== this.PROOF_SIZE) {
      throw new Error(
        `Invalid proof size for circuit ${circuitType}: expected ${this.PROOF_SIZE}, got ${formattedProofData.length}`,
      )
    }
    // added 7 for the name proofs
    if (![2, 5, 3, 7].includes(publicInputs.length)) {
      throw new Error(
        `Invalid public inputs size for circuit ${circuitType}: expected 2, 5, or 10, got ${publicInputs.length}`,
      )
    }
    if (commitments.length !== 2) {
      throw new Error(
        `Invalid commitments size for circuit ${circuitType}: expected 2, got ${commitments.length}`,
      )
    }
  }

  private static logError(context: string, error: unknown): void {
    console.error(`Error in ${context}:`, error)
    if (error instanceof Error) {
      console.error("Error message:", error.message)
      console.error("Error stack:", error.stack)
    }
  }

  private static findProofsByKeywords(proofs: ProofResult[]): {
    proofA: ProofResult | undefined
    proofB: ProofResult | undefined
    proofC: ProofResult | undefined
    proofD: ProofResult | undefined
  } {
    const proofKeywords = ZKPASSPORT_CONFIG.PROOF_KEYWORDS
    return {
      proofA: proofs.find((p) => p.name?.toLowerCase().includes(proofKeywords.A)),
      proofB: proofs.find((p) => p.name?.toLowerCase().includes(proofKeywords.B)),
      proofC: proofs.find((p) => p.name?.toLowerCase().includes(proofKeywords.C)),
      proofD: proofs.find((p) => p.name?.toLowerCase().includes(proofKeywords.D)),
    }
  }

  private static validateProofOrder(proofs: ProofResult[]): boolean {
    const proofKeywords = ZKPASSPORT_CONFIG.PROOF_KEYWORDS
    const expectedProofOrder = [proofKeywords.A, proofKeywords.B, proofKeywords.C, proofKeywords.D]

    const detectedOrder = proofs.map((proof) => {
      const name = proof.name?.toLowerCase()
      if (name?.includes(proofKeywords.A)) return proofKeywords.A
      if (name?.includes(proofKeywords.B)) return proofKeywords.B
      if (name?.includes(proofKeywords.C)) return proofKeywords.C
      if (name?.includes(proofKeywords.D)) return proofKeywords.D
      return "unknown"
    })

    let isCorrectOrder = true
    for (let i = 0; i < Math.min(detectedOrder.length, expectedProofOrder.length); i++) {
      if (detectedOrder[i] !== expectedProofOrder[i]) {
        isCorrectOrder = false
        console.error(
          `Incorrect proof at position ${i}: expected ${expectedProofOrder[i]}, got ${detectedOrder[i]}`,
        )
      }
    }

    if (!isCorrectOrder) {
      console.error("Proofs are not in the correct order. This may lead to verification failure.")
      console.error("The proofs must follow this order:", expectedProofOrder.join(" → "))
    } else {
      console.log("✓ Proofs are in the correct order")
    }

    return isCorrectOrder
  }

  /**
   * Format all proofs for the smart contract
   * @param proofs - Array of proof results to format
   * @returns Promise resolving to contract proof data or undefined if an error occurs
   */
  public static async formatProofsForContract(
    proofs: ProofResult[],
  ): Promise<ContractProofData | undefined> {
    try {
      // Validate number of proofs
      if (proofs.length !== 4) {
        console.error(`Incorrect number of proofs: expected 4, got ${proofs.length}`)
        return undefined
      }

      // Validate proof order
      this.validateProofOrder(proofs)

      // Find proofs by keywords
      // TODO: this can be replaced by the index
      const { proofA, proofB, proofC, proofD } = this.findProofsByKeywords(proofs)

      // Check if all required proofs were found
      if (!proofA || !proofB || !proofC || !proofD) {
        this.logMissingProofs(proofA, proofB, proofC, proofD)
        return undefined
      }

      // Initialize circuit manifest
      this.circuitManifest = await this.registryClient.getCircuitManifest(undefined, {
        version: proofA.version,
      })

      // Format all subcircuits
      const formattedProofs = await this.formatAllSubCircuits(proofA, proofB, proofC, proofD)

      // Validate chain integrity
      const chainValidation = this.validateProofChain(formattedProofs)
      if (!chainValidation.isValid) {
        console.error("✗ Proof chain integrity verification failed")
        return undefined
      }

      console.log("✓ Proof chain integrity verified successfully")

      // Create final contract data
      return this.createContractProofData(formattedProofs, chainValidation.scopedNullifier)
    } catch (error) {
      this.logError("formatProofsForContract", error)
      return undefined
    }
  }

  private static logMissingProofs(
    proofA: ProofResult | undefined,
    proofB: ProofResult | undefined,
    proofC: ProofResult | undefined,
    proofD: ProofResult | undefined,
  ): void {
    console.error("Missing required proofs:")
    if (!proofA) console.error("- Missing DSC proof (Circuit A)")
    if (!proofB) console.error("- Missing ID Data proof (Circuit B)")
    if (!proofC) console.error("- Missing Integrity proof (Circuit C)")
    if (!proofD) console.error("- Missing Disclosure proof (Circuit D)")
  }

  private static async formatAllSubCircuits(
    proofA: ProofResult,
    proofB: ProofResult,
    proofC: ProofResult,
    proofD: ProofResult,
  ) {
    console.log("Formatting proofs in correct order...")

    console.log("Formatting proof A (DSC):", proofA.name)
    const formattedProofA = await this.formatSubCircuit(proofA, "A")

    console.log("Formatting proof B (ID Data):", proofB.name)
    const formattedProofB = await this.formatSubCircuit(proofB, "B")

    console.log("Formatting proof C (Integrity):", proofC.name)
    const formattedProofC = await this.formatSubCircuit(proofC, "C")

    console.log("Formatting proof D (Disclosure):", proofD.name)
    const formattedProofD = await this.formatSubCircuit(proofD, "D")

    return { formattedProofA, formattedProofB, formattedProofC, formattedProofD }
  }

  private static validateProofChain(formattedProofs: {
    formattedProofA: SubCircuitProof
    formattedProofB: SubCircuitProof
    formattedProofC: SubCircuitProof
    formattedProofD: SubCircuitProof
  }): { isValid: boolean; scopedNullifier: bigint } {
    const { formattedProofA, formattedProofB, formattedProofC, formattedProofD } = formattedProofs

    // Extract the scoped nullifier from the last element of proof D's public inputs
    const scopedNullifier = formattedProofD.public_inputs[formattedProofD.public_inputs.length - 1]
    if (scopedNullifier === undefined) {
      throw new Error("Failed to extract scoped nullifier from proof data")
    }

    console.log("Scoped nullifier (zkID):", scopedNullifier.toString())

    // Check all connections in the proof chain
    const chainConnections = [
      // A output -> B input
      formattedProofA.commitments[1] === formattedProofB.commitments[0],
      // B output -> C input
      formattedProofB.commitments[1] === formattedProofC.commitments[0],
      // C output -> D input
      formattedProofC.commitments[1] === formattedProofD.commitments[0],
      // D output = nullifier
      formattedProofD.commitments[1] === BigInt(scopedNullifier),
    ]

    const isValid = chainConnections.every((check) => check)

    return { isValid, scopedNullifier }
  }

  private static createContractProofData(
    formattedProofs: {
      formattedProofA: SubCircuitProof
      formattedProofB: SubCircuitProof
      formattedProofC: SubCircuitProof
      formattedProofD: SubCircuitProof
    },
    scopedNullifier: bigint,
  ): ContractProofData {
    const { formattedProofA, formattedProofB, formattedProofC, formattedProofD } = formattedProofs

    return {
      vkeys: {
        vkey_a: formattedProofA.vkey,
        vkey_b: formattedProofB.vkey,
        vkey_c: formattedProofC.vkey,
        vkey_d: formattedProofD.vkey,
      },
      proofs: {
        proof_a: formattedProofA.proof,
        proof_b: formattedProofB.proof,
        proof_c: formattedProofC.proof,
        proof_d: formattedProofD.proof,
      },
      vkey_hashes: {
        vkey_hash_a: formattedProofA.vkey_hash,
        vkey_hash_b: formattedProofB.vkey_hash,
        vkey_hash_c: formattedProofC.vkey_hash,
        vkey_hash_d: formattedProofD.vkey_hash,
      },
      public_inputs: {
        input_a: formattedProofA.public_inputs,
        input_b: formattedProofB.public_inputs,
        input_c: formattedProofC.public_inputs,
        input_d: formattedProofD.public_inputs,
      },
      committed_inputs: formattedProofD.committed_inputs,
    }
  }

  /**
   * Get verification key for a circuit using name and hash
   * @param proofResult - The proof result containing circuit information
   * @returns Promise resolving to an array of bigints representing the verification key or undefined
   */
  public static async getCircuitVerificationKey(
    proofResult: ProofResult,
  ): Promise<{ vkeyFields: bigint[]; vkeyHash: string } | undefined> {
    try {
      this.validateProofResult(proofResult)

      const hostedPackagedCircuit = await this.registryClient.getPackagedCircuit(
        proofResult.name!,
        this.circuitManifest,
      )

      if (hostedPackagedCircuit && hostedPackagedCircuit.vkey) {
        const vkeyUint8Array = this.base64ToUint8Array(hostedPackagedCircuit.vkey)
        const vkeyFieldsString = ultraVkToFields(vkeyUint8Array)

        const vkeyFields: bigint[] = vkeyFieldsString.map((f: string) =>
          BigInt(f.startsWith("0x") ? f : "0x" + f),
        )

        return { vkeyFields, vkeyHash: proofResult.vkeyHash! }
      }

      return undefined
    } catch (error) {
      this.logError("getCircuitVerificationKey", error)
      return undefined
    }
  }

  private static validateProofResult(proofResult: ProofResult): void {
    if (!proofResult.name || !proofResult.vkeyHash || !proofResult.version || !proofResult.proof) {
      throw new Error("Missing required proof information (name, vkeyHash, version, or proof)")
    }
  }

  /**
   * Unified function to format circuit proof data structures
   * @param proofResult - The proof result to format
   * @param circuitType - The type of circuit (A, B, C, or D)
   * @returns Promise resolving to an object containing vkey, proof, and public_inputs
   */
  public static async formatSubCircuit(
    proofResult: ProofResult,
    circuitType: CircuitType,
  ): Promise<SubCircuitProof> {
    try {
      // Get the proof data
      const proofData = getProofData(
        proofResult.proof as string,
        getNumberOfPublicInputs(proofResult.name!),
      )

      let committedInputs: CommittedInputs | undefined = undefined

      const formattedProofData = this.proofToBigIntArray(proofData.proof)

      // Get verification key
      const fetchedVkey = await this.getCircuitVerificationKey(proofResult)
      assert(fetchedVkey, "Failed to get verification key")

      // Extract public inputs and commitments based on circuit type
      const { publicInputs, commitments } = this.extractCommitments(
        proofData,
        circuitType,
        proofResult.name,
      )

      console.log("Public inputs: for proof", proofResult.name, publicInputs)

      // Validate all data
      this.validateProofData(
        fetchedVkey.vkeyFields,
        formattedProofData,
        publicInputs,
        commitments,
        circuitType,
      )

      if (circuitType === "D" && proofResult.committedInputs && proofResult.name) {
        committedInputs =
          proofResult.committedInputs[proofResult.name as keyof typeof proofResult.committedInputs]
      }

      return {
        vkey: fetchedVkey.vkeyFields,
        proof: formattedProofData,
        public_inputs: publicInputs,
        vkey_hash: BigInt(fetchedVkey.vkeyHash),
        commitments: commitments,
        committed_inputs: committedInputs,
      }
    } catch (error) {
      this.logError(`formatSubCircuit${circuitType}`, error)
      throw new Error(`Failed to format SubCircuit${circuitType}: Invalid or missing data`)
    }
  }

  /**
   * Format a name into MRZ format and generate disclosed bytes with mask
   * @param firstName - First name to encode
   * @param lastName - Last name to encode
   * @param idType - Type of ID document (passport or id_card)
   * @returns Object containing disclosedBytes, discloseMask, and formatted name
   */
  public static formatName(
    firstName: string,
    lastName: string,
    idType: "passport" | "id_card" = "passport", // We will just start with assuming passport
  ): {
    disclosedBytes: number[]
    discloseMask: number[]
    formattedName: string
  } {
    // MRZ format: LASTNAME<<FIRSTNAME
    // Convert to uppercase and replace spaces with chevrons
    const formattedLastName = lastName.toUpperCase().replace(/\s+/g, "<")
    const formattedFirstName = firstName.toUpperCase().replace(/\s+/g, "<")
    const formattedName = `${formattedLastName}<<${formattedFirstName}`

    // Convert the formatted name to ASCII byte array
    const nameBytes = Array.from(formattedName).map((char) => char.charCodeAt(0))

    // Determine array size and name position based on ID type
    const MAX_MRZ_LENGTH = 90 // ID_CARD_MRZ_LENGTH
    const nameStart = idType === "id_card" ? 60 : 5
    const nameEnd = idType === "id_card" ? 90 : 44
    const nameLength = nameEnd - nameStart

    // Initialize disclosed bytes and mask arrays with zeros
    const disclosedBytes = new Array(MAX_MRZ_LENGTH).fill(0)
    const discloseMask = new Array(MAX_MRZ_LENGTH).fill(0)

    // Place name bytes in the correct position, pad with zeros if too short
    // or truncate if too long
    const bytesToCopy = Math.min(nameBytes.length, nameLength)
    for (let i = 0; i < bytesToCopy; i++) {
      disclosedBytes[nameStart + i] = nameBytes[i]
      discloseMask[nameStart + i] = 1
    }

    // Pad remaining name field with zeros if name is shorter than field length
    // (already initialized to 0, mask stays 0 for padding)

    return {
      disclosedBytes,
      discloseMask,
      formattedName,
    }
  }

  private static proofToBigIntArray(proof: string[]): bigint[] {
    return proof.map((hexStr: string) => {
      return BigInt(hexStr.startsWith("0x") ? hexStr : `0x${hexStr}`)
    })
  }

  private static extractCommitments(
    proofData: any,
    circuitType: CircuitType,
    proofName?: string,
  ): { publicInputs: bigint[]; commitments: bigint[] } {
    const publicInputs = proofData.publicInputs
    console.log("Public inputs: for proof", proofName, publicInputs)

    let commitments: bigint[] = []

    try {
      switch (circuitType) {
        case "A": // DSC proof
          const root = getMerkleRootFromDSCProof(proofData)
          const commitment = getCommitmentFromDSCProof(proofData)
          commitments = [root, commitment]
          break

        case "B": // ID Data proof
          const commitmentInB = getCommitmentInFromIDDataProof(proofData)
          const commitmentOutB = getCommitmentOutFromIDDataProof(proofData)
          commitments = [commitmentInB, commitmentOutB]
          break

        case "C": // Integrity proof
          const commitmentInC = getCommitmentInFromIntegrityProof(proofData)
          const commitmentOutC = getCommitmentOutFromIntegrityProof(proofData)
          commitments = [commitmentInC, commitmentOutC]
          break

        case "D": // Disclosure proof
          const commitmentInD = getCommitmentInFromDisclosureProof(proofData)
          const nullifier = getNullifierFromDisclosureProof(proofData)
          commitments = [commitmentInD, nullifier]
          break
      }
    } catch (extractionError) {
      console.error(`Error extracting public inputs for SubCircuit${circuitType}:`, extractionError)
      throw extractionError
    }

    return { publicInputs, commitments }
  }

  public static base64ToUint8Array(base64: string): Uint8Array {
    const buffer = Buffer.from(base64, "base64")
    return new Uint8Array(buffer)
  }
}

export class CompressedProofHelper {
  /**
   * @param proof - Single ProofResult from compressed fixture
   * @returns Promise resolving to SubCircuitProof with the formatted proof data
   */
  public static async formatCompressedProofForContract(
    proof: ProofResult,
  ): Promise<SubCircuitProof | undefined> {
    try {
      console.log("Formatting compressed proof:", proof.name)

      // Validate that we have a proof
      if (
        !proof.name ||
        !proof.proof ||
        !proof.version ||
        !proof.vkeyHash ||
        !proof.committedInputs
      ) {
        console.error("Invalid proof data: missing required fields")
        return undefined
      }

      const registryClient = new RegistryClient({
        chainId: ZKPASSPORT_CONFIG.CHAIN_ID,
      })

      //get manifest
      const circuitManifest = await registryClient.getCircuitManifest(undefined, {
        version: proof.version,
      })

      //get packaged circuit
      const packagedCircuit = await registryClient.getPackagedCircuit(proof.name!, circuitManifest)
      const vkeyString = ultraVkToFields(
        new Uint8Array(Buffer.from(packagedCircuit.vkey, "base64")),
      )
      const vkey = vkeyString.map((f: string) => BigInt(f.startsWith("0x") ? f : "0x" + f))

      //get the pub inputs
      const proofData = getProofData(proof.proof as string, getNumberOfPublicInputs(proof.name!))
      const publicInputs = proofData.publicInputs
      const newProof = proofData.proof.map((hexStr: string) => {
        return BigInt(hexStr.startsWith("0x") ? hexStr : `0x${hexStr}`)
      })

      const newPublicInputs = publicInputs.map((hexStr: string) => {
        return BigInt(hexStr.startsWith("0x") ? hexStr : `0x${hexStr}`)
      })

      return {
        vkey: vkey,
        proof: newProof,
        public_inputs: newPublicInputs, //convert to bigint
        vkey_hash: BigInt(proof.vkeyHash),
        commitments: [],
      }
    } catch (error) {
      console.error("Error in formatCompressedProofForContract:", error)
      if (error instanceof Error) {
        console.error("Error message:", error.message)
        console.error("Error stack:", error.stack)
      }
      return undefined
    }
  }
}
