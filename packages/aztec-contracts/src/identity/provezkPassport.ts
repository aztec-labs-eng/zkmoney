import { CompiledCircuit, Noir } from "@noir-lang/noir_js"
import { UltraHonkBackend } from "@aztec/bb.js"
import {
  getNumberOfPublicInputs,
  getProofData,
  PackagedCircuit,
  ProofData,
  ProofResult,
} from "@zkpassport/utils"
import { getNoir } from "../email/proveJWT.js"
import { utils } from "@shield-labs/utils"
import { RegistryClient } from "@zkpassport/registry"
import { ZKPASSPORT_CONFIG } from "./ZkPassportHelper.js"

const BB_THREADS = 8

export class Circuit {
  public backend?: UltraHonkBackend
  public noir?: Noir
  public version?: string
  private circuitName?: string
  private packagedCircuit?: PackagedCircuit

  async init(proofResult: ProofResult) {
    console.log(`🔄 Circuit.init() starting for proof: ${proofResult.name}`)
    console.log(`  - Proof version: ${proofResult.version}`)
    console.log(`  - Proof type: ${typeof proofResult.proof}`)
    console.log(`  - Proof length: ${proofResult.proof?.length}`)

    try {
      const { Noir } = await import("@noir-lang/noir_js")
      const { UltraHonkBackend } = await import("@aztec/bb.js")
      console.log("✅ Successfully imported Noir and UltraHonkBackend")

      console.log("🔄 Fetching packaged circuit...")
      const circuit = await this.getPackagedCircuit(proofResult)
      this.packagedCircuit = circuit // Store for later use in verification
      console.log("✅ Packaged circuit fetched successfully")
      console.log(`  - Circuit bytecode length: ${circuit.bytecode?.length}`)
      console.log(`  - Has verification key: ${circuit.vkey ? "Yes" : "No"}`)

      console.log(`🔄 Initializing Noir with circuit...`)
      this.noir = new Noir(circuit as any)
      if (!this.noir) {
        throw new Error("Failed to initialize Noir - noir instance is null")
      }
      console.log("✅ Noir initialized successfully")

      console.log(`🔄 Initializing UltraHonkBackend with ${BB_THREADS} threads...`)
      this.backend = new UltraHonkBackend(circuit.bytecode, { threads: BB_THREADS })
      if (!this.backend) {
        throw new Error("Failed to initialize UltraHonkBackend - backend instance is null")
      }
      console.log("✅ UltraHonkBackend initialized successfully")

      this.circuitName = proofResult.name
      this.version = proofResult.version

      console.log(`✅ Circuit.init() completed successfully for ${proofResult.name}`)
    } catch (error) {
      console.error(`❌ Circuit.init() failed for ${proofResult.name}:`, error)
      throw new Error(
        `Circuit initialization failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  async destroy() {
    console.log(`🔄 Circuit.destroy() starting for ${this.circuitName || "unknown circuit"}`)

    if (!this.backend) {
      console.log("⏭️ No backend to destroy, skipping cleanup")
      return
    }

    try {
      console.log("🔄 Destroying UltraHonkBackend...")
      await this.backend.destroy()
      console.log("✅ UltraHonkBackend destroyed successfully")

      this.backend = undefined
      this.noir = undefined
      this.circuitName = undefined
      this.version = undefined
      this.packagedCircuit = undefined

      console.log(`✅ Circuit.destroy() completed successfully`)
    } catch (error) {
      console.error(`❌ Circuit.destroy() failed:`, error)
      throw new Error(
        `Circuit cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  async getProofData(proofResult: ProofResult) {
    console.log(`🔄 Extracting proof data for ${proofResult.name}...`)

    try {
      const numberOfPublicInputs = getNumberOfPublicInputs(proofResult.name!)
      console.log(`  - Expected public inputs: ${numberOfPublicInputs}`)

      const proofData = getProofData(proofResult.proof as string, numberOfPublicInputs)

      console.log(`✅ Proof data extracted successfully`)
      console.log(`  - Actual public inputs: ${proofData.publicInputs?.length}`)
      console.log(`  - Proof length: ${proofData.proof?.length}`)

      return proofData
    } catch (error) {
      console.error(`❌ Failed to extract proof data for ${proofResult.name}:`, error)
      throw new Error(
        `Proof data extraction failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  async getPackagedCircuit(proofResult: ProofResult): Promise<PackagedCircuit> {
    console.log(`🔄 Fetching packaged circuit for ${proofResult.name}...`)
    console.log(`  - Version: ${proofResult.version}`)
    console.log(`  - Chain ID: ${ZKPASSPORT_CONFIG.CHAIN_ID}`)

    try {
      const registryClient = new RegistryClient({
        chainId: ZKPASSPORT_CONFIG.CHAIN_ID,
      })
      console.log("✅ Registry client created")

      console.log("🔄 Fetching circuit manifest...")
      const circuitManifest = await registryClient.getCircuitManifest(undefined, {
        version: proofResult.version,
      })
      console.log("✅ Circuit manifest fetched")

      console.log("🔄 Fetching hosted packaged circuit...")
      const hostedPackagedCircuit = await registryClient.getPackagedCircuit(
        proofResult.name!,
        circuitManifest,
      )
      console.log("✅ Hosted packaged circuit fetched")

      return hostedPackagedCircuit
    } catch (error) {
      console.error(`❌ Failed to fetch packaged circuit for ${proofResult.name}:`, error)
      throw new Error(
        `Packaged circuit fetch failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  /**
   * Verify proof using BarretenbergVerifier (zkPassport SDK approach)
   * This is the recommended method that matches the official zkPassport SDK
   */
  async verifyWithBarretenberg(proof: ProofData): Promise<boolean> {
    console.log(
      `🔄 Circuit.verifyWithBarretenberg() starting for ${this.circuitName || "unknown circuit"}`,
    )
    console.log(`  - Public inputs count: ${proof.publicInputs?.length}`)
    console.log(`  - Proof data length: ${proof.proof?.length}`)

    if (!this.packagedCircuit) {
      const error = "Packaged circuit not available - call init() first"
      console.error(`❌ ${error}`)
      throw new Error(error)
    }

    if (!this.packagedCircuit.vkey) {
      const error = "Verification key not available in packaged circuit"
      console.error(`❌ ${error}`)
      throw new Error(error)
    }

    try {
      console.log("🔄 Importing BarretenbergVerifier from legacy version (0.82.2)...")
      // Use the legacy version of @aztec/bb.js that's compatible with zkPassport proofs
      const { BarretenbergVerifier } = await import("@aztec/bb.js-legacy")
      const verifier = new BarretenbergVerifier()
      console.log("✅ BarretenbergVerifier (legacy) created")

      console.log("🔄 Preparing verification key...")
      const vkeyBytes = Buffer.from(this.packagedCircuit.vkey, "base64")
      console.log(`  - VKey buffer length: ${vkeyBytes.length}`)

      console.log("🔄 Preparing proof data for verification...")
      const proofData = {
        proof: Buffer.from(proof.proof.join(""), "hex"),
        publicInputs: proof.publicInputs,
      }
      console.log(`  - Proof buffer length: ${proofData.proof.length}`)

      console.log("🔄 Verifying proof with BarretenbergVerifier (legacy)...")
      const verified = await verifier.verifyUltraHonkProof(proofData, new Uint8Array(vkeyBytes))

      console.log(`✅ BarretenbergVerifier (legacy) verification completed for ${this.circuitName}`)
      console.log(`  - Result: ${verified ? "VALID" : "INVALID"}`)

      return verified
    } catch (error) {
      console.error(`❌ Circuit.verifyWithBarretenberg() failed for ${this.circuitName}:`, error)
      throw new Error(
        `BarretenbergVerifier (legacy) verification failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  /**
   * Verify proof using UltraHonkBackend (legacy method)
   * This method is kept for compatibility but verifyWithBarretenberg is recommended
   */
  async verify(proof: ProofData): Promise<boolean> {
    console.log(`🔄 Circuit.verify() starting for ${this.circuitName || "unknown circuit"}`)
    console.log(`  - Public inputs count: ${proof.publicInputs?.length}`)
    console.log(`  - Proof data length: ${proof.proof?.length}`)

    if (!this.backend) {
      const error = "Backend not initialized - call init() first"
      console.error(`❌ ${error}`)
      throw new Error(error)
    }

    try {
      console.log("🔄 Preparing proof data for verification...")
      const proofData = {
        publicInputs: proof.publicInputs,
        proof: Buffer.from(proof.proof.join(""), "hex"),
      }
      console.log(`  - Proof buffer length: ${proofData.proof.length}`)

      console.log("🔄 Verifying proof with UltraHonkBackend...")
      const verified = await this.backend.verifyProof(proofData)

      console.log(`✅ UltraHonkBackend verification completed for ${this.circuitName}`)
      console.log(`  - Result: ${verified ? "VALID" : "INVALID"}`)

      return verified
    } catch (error) {
      console.error(`❌ Circuit.verify() failed for ${this.circuitName}:`, error)
      throw new Error(
        `UltraHonkBackend verification failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }
}

// export const getNoirPassport = utils.lazyValue(async (circuit: PackagedCircuit) => {

//   const { Noir } = await import("@noir-lang/noir_js")
//   const { UltraHonkBackend } = await import("@aztec/bb.js")
//   const noir = new Noir(circuit as any)
//   const threads = typeof navigator !== "undefined" ? navigator.hardwareConcurrency : 4
//   console.log(`Using ${threads} threads`)
//   const backend = new UltraHonkBackend(circuit.bytecode, { threads })
//   return { noir, backend }
// })
