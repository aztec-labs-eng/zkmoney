/**
 * AppAttestService — Manages device enrollment and per-transaction
 * ZK fee payment using Apple App Attest + Noir cert chain proofs.
 *
 * Uses noir-prover module for UltraHonk proving (which internally uses
 * acvm_rn_js for witness generation and bb-rn.js for proving).
 *
 * Enrollment (once per device):
 *   1. Generate random Grumpkin keypair
 *   2. Embed Grumpkin pubkey + tagging pubkey in client_data
 *   3. Call AppAttest.attestKey() to bind it to Apple attestation
 *   4. Parse attestation → build circuit inputs → generate witness → prove
 *   5. Cache proof + keys
 *
 * Per-transaction:
 *   1. Load cached proof + Grumpkin private key
 *   2. Schnorr-sign approval hash
 *   3. Construct ZKAppAttestFeePaymentMethod
 */

import { Fr } from "@aztec/foundation/curves/bn254"
import { GasSettings } from "@aztec/stdlib/gas"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FunctionSelector } from "@aztec/stdlib/abi"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { poseidon2Hash, poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { DomainSeparator } from "@aztec/constants"
import { canonicalGenerationStack } from "@obsidion/front-core"
import { poseidon2HashPacked } from "./appAttestCrypto"

import {
  setupCircuit,
  generateProof,
  clearCircuit,
  PackagedCircuit,
  ProofResult,
} from "../../../modules/noir-prover"

import { AppAttest } from "../../../modules/app-attest"

import { ZKAppAttestFeePaymentMethod } from "@obsidion/sdk"
import { SecureGrumpkinKey } from "@obsidion/react-native-keys"

import { AppAttestStorage } from "./AppAttestStorage"
import type { AppAttestEnrollment } from "./AppAttestStorage"
import {
  SPONSOR_ZK_SELECTOR_SIGNATURE,
  SPONSOR_ZK_SELECTOR_SIGNATURE_V4,
} from "./appAttestConstants"
import {
  parseAppleKeyAttestation,
  buildClientData,
  buildCircuitInputs,
  getAsn1ElementLength,
} from "./appAttestUtils"
import { logger } from "@/utils/logger"

export interface TaggingPublicKey {
  x: Fr
  y: Fr
}

export class AppAttestService {
  private schnorr = new Schnorr()
  private enrollmentData: AppAttestEnrollment | null = null
  private sponsorZkSelectorByStack: Partial<Record<"v4" | "v5", number>> = {}

  /**
   * Check if the device supports App Attest.
   */
  isSupported(): boolean {
    return AppAttest.isSupported()
  }

  /**
   * Check if the device is already enrolled.
   */
  async isEnrolled(): Promise<boolean> {
    return AppAttestStorage.get().isEnrolled()
  }

  /**
   * Perform device enrollment:
   * Generate Grumpkin key → App Attest → generate cert chain proof → cache.
   *
   * @param circuitManifest The compiled circuit manifest (with base64 bytecode + ABI)
   * @param vk Base64-encoded verification key
   * @returns Structured proof result with proof fields, public inputs, and VK bytes
   */
  async enroll(
    circuitManifest: PackagedCircuit,
    vk: string,
    taggingPublicKey: TaggingPublicKey,
  ): Promise<ProofResult> {
    try {
      // 1. Generate random Grumpkin keypair
      const grumpkinPrivKey = GrumpkinScalar.random()
      const grumpkinPubKey = await this.schnorr.computePublicKey(grumpkinPrivKey)
      const pubKeyBuf = grumpkinPubKey.toBuffer()
      const grumpkinPkX = pubKeyBuf.subarray(0, 32)
      const grumpkinPkY = pubKeyBuf.subarray(32, 64)

      const tpkMX = taggingPublicKey.x.toBuffer()
      const tpkMY = taggingPublicKey.y.toBuffer()
      // Hash the tagging pubkey the way the selected generation's circuit does
      // (same seam as getAppAttestCircuitManifest): v4 circuits use plain
      // Poseidon2([x, y]); v5 uses the single-public-key domain separator,
      // matching @aztec/stdlib hashPublicKey.
      const tpkMHash =
        canonicalGenerationStack() === "v4"
          ? await poseidon2Hash([taggingPublicKey.x, taggingPublicKey.y])
          : await poseidon2HashWithSeparator(
              [taggingPublicKey.x, taggingPublicKey.y],
              DomainSeparator.SINGLE_PUBLIC_KEY_HASH,
            )

      // 2. Build client_data with Grumpkin pubkey and tagging pubkey
      const clientData = buildClientData(
        new Uint8Array(grumpkinPkX),
        new Uint8Array(grumpkinPkY),
        new Uint8Array(tpkMX),
        new Uint8Array(tpkMY),
      )

      // 3. Hash client_data for App Attest using Poseidon2 (matching the circuit's nonce verification)
      // The circuit computes: nonce = SHA256(auth_data || Poseidon2_packed(client_data))
      // So we must pass Poseidon2_packed(client_data) as the clientDataHash to attestKey()
      const clientDataLen = getAsn1ElementLength(clientData)
      const clientDataHashField = await poseidon2HashPacked(clientData, clientDataLen)
      const clientDataHash = clientDataHashField.toBuffer()
      const clientDataHashB64 = btoa(String.fromCharCode(...new Uint8Array(clientDataHash)))

      // 4. Generate App Attest key and attestation
      const keyId = await AppAttest.generateKey()
      const attestationB64 = await AppAttest.attestKey(keyId, clientDataHashB64)

      // 5. Parse attestation and build circuit inputs
      const attestation = parseAppleKeyAttestation(attestationB64)
      const inputs = buildCircuitInputs(attestation, clientData)
      // 6. Generate UltraHonk proof via noir-prover
      // (handles: ABI encode → ACVM execute → prove, all with native Rust backends)
      const circuitId = await setupCircuit(circuitManifest)
      const proofResult = await generateProof(inputs, circuitId, vk)
      await clearCircuit(circuitId)

      const grumpkinPkXFr = Fr.fromBuffer(Buffer.from(grumpkinPkX))
      const grumpkinPkYFr = Fr.fromBuffer(Buffer.from(grumpkinPkY))
      this.validateProofPublicInputs(
        proofResult.publicInputs,
        grumpkinPkXFr,
        grumpkinPkYFr,
        tpkMHash,
      )

      // Store private key in Keychain — never in AsyncStorage
      await SecureGrumpkinKey.storeGrumpkinKey(grumpkinPrivKey.toBuffer().toString("hex"))

      const data: AppAttestEnrollment = {
        attestKeyId: keyId,
        grumpkinPkX: grumpkinPkXFr.toString(),
        grumpkinPkY: grumpkinPkYFr.toString(),
        tpkMHash: tpkMHash.toString(),
      }

      await AppAttestStorage.get().saveEnrollment(data)
      this.enrollmentData = data

      return proofResult
    } catch (error) {
      logger.error("Enrollment failed:", error)
      throw error
    }
  }

  /**
   * Load cached enrollment data from storage.
   */
  private async loadEnrollmentData(): Promise<AppAttestEnrollment> {
    if (this.enrollmentData) return this.enrollmentData

    const data = await AppAttestStorage.get().getEnrollment()
    if (!data) {
      throw new Error("AppAttestService: Not enrolled. Call enroll() first.")
    }

    this.enrollmentData = data
    return this.enrollmentData
  }

  /**
   * Create a ZK App Attest fee payment method for a transaction.
   */
  async createFeePaymentMethod(params: {
    fpcAddress: AztecAddress
    gasSettings: GasSettings
    tpkMHash: Fr
    date: number
    txIndex: number
    certChainVkey: Fr[]
    certChainProof: Fr[]
    certChainPublicInputs: Fr[]
  }): Promise<ZKAppAttestFeePaymentMethod> {
    const data = await this.loadEnrollmentData()

    if (params.certChainPublicInputs.length !== 4) {
      throw new Error("AppAttestService: cert-chain proof must expose 4 public inputs.")
    }

    const storedGrumpkinPkX = Fr.fromHexString(data.grumpkinPkX)
    const storedGrumpkinPkY = Fr.fromHexString(data.grumpkinPkY)
    const storedTpkMHash = Fr.fromHexString(data.tpkMHash)
    const grumpkinPkX = params.certChainPublicInputs[0]!
    const grumpkinPkY = params.certChainPublicInputs[1]!
    const rootCaHash = params.certChainPublicInputs[2]!
    const provenTpkMHash = params.certChainPublicInputs[3]!

    this.assertFrEqual(grumpkinPkX, storedGrumpkinPkX, "cached proof grumpkin_pk_x mismatch")
    this.assertFrEqual(grumpkinPkY, storedGrumpkinPkY, "cached proof grumpkin_pk_y mismatch")
    this.assertFrEqual(provenTpkMHash, storedTpkMHash, "cached proof tpk_m_hash mismatch")
    this.assertFrEqual(provenTpkMHash, params.tpkMHash, "requested tpk_m_hash mismatch")

    // Always read from Keychain — never from the in-memory cache
    const grumpkinKeyHex = await SecureGrumpkinKey.loadGrumpkinKey()
    if (!grumpkinKeyHex) {
      throw new Error("AppAttestService: Grumpkin private key not found in Keychain.")
    }
    const grumpkinPrivKey = GrumpkinScalar.fromBuffer(Buffer.from(grumpkinKeyHex, "hex"))

    // Sign the approval hash with the Grumpkin key
    const sponsorZkSelector = await this.getSponsorZkSelector()
    const approvalHash = await poseidon2HashWithSeparator(
      [BigInt(params.date), BigInt(params.txIndex), provenTpkMHash.toBigInt()],
      sponsorZkSelector,
    )

    const signature = await this.schnorr.constructSignature(approvalHash, grumpkinPrivKey)
    const sigBytes = Array.from(signature.toBuffer())

    const methodArgs = [
      params.fpcAddress,
      params.gasSettings,
      params.certChainVkey,
      params.certChainProof,
      grumpkinPkX,
      grumpkinPkY,
      rootCaHash,
      provenTpkMHash,
      sigBytes,
      params.date,
      params.txIndex,
    ] as const

    // Generation seam: the deployed v4 FPC's entrypoint takes a 500-field
    // proof and raw u8 signature — the live (v5) payment method encodes the v5
    // shape (458 fields, limb-packed signature) and computes the wrong
    // selector for it. Same dynamic-import discipline as v4BootWallet.
    if (canonicalGenerationStack() === "v4") {
      const { ZKAppAttestFeePaymentMethod: V4Method } = await import("@obsidion/sdk-mobile-v4")
      return new (V4Method as any)(...methodArgs) as ZKAppAttestFeePaymentMethod
    }

    return new ZKAppAttestFeePaymentMethod(...methodArgs)
  }

  private validateProofPublicInputs(
    publicInputs: Fr[],
    grumpkinPkX: Fr,
    grumpkinPkY: Fr,
    tpkMHash: Fr,
  ) {
    if (publicInputs.length !== 4) {
      throw new Error("AppAttestService: generated proof must expose 4 public inputs.")
    }
    this.assertFrEqual(publicInputs[0]!, grumpkinPkX, "generated proof grumpkin_pk_x mismatch")
    this.assertFrEqual(publicInputs[1]!, grumpkinPkY, "generated proof grumpkin_pk_y mismatch")
    this.assertFrEqual(publicInputs[3]!, tpkMHash, "generated proof tpk_m_hash mismatch")
  }

  // The approval-hash domain is the FPC entrypoint selector, which differs per
  // generation (the v4/v5 contracts take different proof/signature shapes).
  // Keyed by stack so a runtime cutover flip recomputes.
  private async getSponsorZkSelector(): Promise<number> {
    const stack = canonicalGenerationStack()
    const cached = this.sponsorZkSelectorByStack[stack]
    if (cached !== undefined) return cached
    const signature =
      stack === "v4" ? SPONSOR_ZK_SELECTOR_SIGNATURE_V4 : SPONSOR_ZK_SELECTOR_SIGNATURE
    const selector = await FunctionSelector.fromSignature(signature)
    const value = Number(selector.toField().toBigInt())
    this.sponsorZkSelectorByStack[stack] = value
    return value
  }

  private assertFrEqual(actual: Fr, expected: Fr, message: string) {
    if (actual.toString() !== expected.toString()) {
      throw new Error(`AppAttestService: ${message}`)
    }
  }
}
