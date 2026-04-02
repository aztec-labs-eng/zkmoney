/**
 * AppAttestService — Manages device enrollment and per-transaction
 * ZK fee payment using Apple App Attest + Noir cert chain proofs.
 *
 * Uses noir-prover module for UltraHonk proving (which internally uses
 * acvm_rn_js for witness generation and bb-rn.js for proving).
 *
 * Enrollment (once per device):
 *   1. Generate random Grumpkin keypair
 *   2. Embed Grumpkin pubkey in client_data
 *   3. Call AppAttestModule.attestKey() to bind it to Apple attestation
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
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { poseidon2Hash, poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { poseidon2HashPacked } from "./appAttestCrypto"
import { sha256 } from "@noble/hashes/sha2"

import {
  setupCircuit,
  generateProof,
  clearCircuit,
  PackagedCircuit,
  ProofResult,
} from "../../modules/noir-prover"

import AppAttestModule from "../../modules/app-attest-module"

import { ZKAppAttestFeePaymentMethod } from "@obsidion/sdk"

import { AppAttestStorage } from "./AppAttestStorage"
import type { AppAttestEnrollment } from "./AppAttestStorage"
import { SPONSOR_ZK_SELECTOR } from "./appAttestConstants"
import {
  parseAppleKeyAttestation,
  buildClientData,
  buildCircuitInputs,
  getPublicKeyCoordinates,
} from "./appAttestUtils"
import { Fieldable } from "@aztec/foundation/serialize"

export class AppAttestService {
  private schnorr = new Schnorr()
  private enrollmentData: AppAttestEnrollment | null = null

  /**
   * Check if the device supports App Attest.
   */
  async isSupported(): Promise<boolean> {
    try {
      return await AppAttestModule.isSupported()
    } catch {
      return false
    }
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
  async enroll(circuitManifest: PackagedCircuit, vk: string): Promise<ProofResult> {
    try {
      console.log("Enrolling")
      // 1. Generate random Grumpkin keypair
      const grumpkinPrivKey = GrumpkinScalar.random()
      const grumpkinPubKey = await this.schnorr.computePublicKey(grumpkinPrivKey)
      const pubKeyBuf = grumpkinPubKey.toBuffer()
      const grumpkinPkX = pubKeyBuf.subarray(0, 32)
      const grumpkinPkY = pubKeyBuf.subarray(32, 64)

      console.log("Grumpkin keypair generated")
      // 2. Build client_data with Grumpkin pubkey
      const clientData = buildClientData(new Uint8Array(grumpkinPkX), new Uint8Array(grumpkinPkY))

      console.log("Client data built")
      // 3. Hash client_data for App Attest using Poseidon2 (matching the circuit's nonce verification)
      // The circuit computes: nonce = SHA256(auth_data || Poseidon2_packed(client_data))
      // So we must pass Poseidon2_packed(client_data) as the clientDataHash to attestKey()
      const clientDataLen = 2 + clientData[1] // ASN.1: tag + length byte + content
      const clientDataHashField = await poseidon2HashPacked(clientData, clientDataLen)
      const clientDataHash = clientDataHashField.toBuffer()
      const clientDataHashB64 = btoa(String.fromCharCode(...new Uint8Array(clientDataHash)))

      console.log("Client data hash computed")
      // 4. Generate App Attest key and attestation
      const keyId = await AppAttestModule.generateKey()
      const attestationB64 = await AppAttestModule.attestKey(keyId, clientDataHashB64)

      console.log("App Attest key generated")
      // 5. Parse attestation and build circuit inputs
      const attestation = parseAppleKeyAttestation(attestationB64)
      const inputs = buildCircuitInputs(attestation, clientData)
      console.log("Circuit inputs built")

      // 6. Generate UltraHonk proof via noir-prover
      // (handles: ABI encode → ACVM execute → prove, all with native Rust backends)
      const circuitId = await setupCircuit(circuitManifest)
      const proofResult = await generateProof(inputs, circuitId, vk)
      await clearCircuit(circuitId)

      // // Verify public outputs match the Grumpkin key we embedded
      const grumpkinPkXFr = Fr.fromBuffer(Buffer.from(grumpkinPkX))
      const grumpkinPkYFr = Fr.fromBuffer(Buffer.from(grumpkinPkY))

      // 11. Compute userIdHash = SHA256(P256 uncompressed pubkey from credential cert)
      const credentialDer = attestation.attStmt.x5c[0]!
      const [credPkX, credPkY] = getPublicKeyCoordinates(credentialDer)
      const p256Uncompressed = new Uint8Array(1 + 32 + 32)
      p256Uncompressed[0] = 0x04
      p256Uncompressed.set(credPkX.slice(0, 32), 1)
      p256Uncompressed.set(credPkY.slice(0, 32), 33)
      const userIdDigest = sha256(p256Uncompressed)
      const userIdHash = Fr.fromBufferReduce(Buffer.from(userIdDigest))

      console.log("User ID hash computed")

      // Compute VKey hash (Poseidon2 of 115 vkey fields — must match FPC constructor arg)
      const { getAppAttestVkey } = await import("./appAttestCircuit")
      const vkeyFields = getAppAttestVkey() as unknown as Fieldable[]
      const vkeyHashFr = await poseidon2Hash(vkeyFields)

      // // Dump enrollment data for fixture extraction
      // console.log("=== ENROLLMENT_FIXTURE_START ===")
      // console.log(
      //   JSON.stringify({
      //     grumpkinPrivKey: grumpkinPrivKey.toBuffer().toString("hex"),
      //     grumpkinPkX: grumpkinPkXFr.toString(),
      //     grumpkinPkY: grumpkinPkYFr.toString(),
      //     userIdHash: userIdHash.toString(),
      //     vkeyHash: vkeyHashFr.toString(),
      //     vkey: vkeyFields.map((f) => f.toString()),
      //   }),
      // )
      // console.log("=== ENROLLMENT_FIXTURE_END ===")

      console.log("Caching enrollment data")
      const data: AppAttestEnrollment = {
        attestKeyId: keyId,
        grumpkinPrivKey: grumpkinPrivKey.toBuffer().toString("hex"),
        grumpkinPkX: grumpkinPkXFr.toString(),
        grumpkinPkY: grumpkinPkYFr.toString(),
        userIdHash: userIdHash.toString(),
        certChainVkey: [vk],
        vkeyHash: vkeyHashFr.toString(),
      }

      await AppAttestStorage.get().saveEnrollment(data)
      this.enrollmentData = data

      return proofResult
    } catch (error) {
      console.error("Enrollment failed:", error)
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
    maxFee?: bigint
  }): Promise<ZKAppAttestFeePaymentMethod> {
    const data = await this.loadEnrollmentData()

    const userIdHash = Fr.fromHexString(data.userIdHash)
    const grumpkinPkX = Fr.fromHexString(data.grumpkinPkX)
    const grumpkinPkY = Fr.fromHexString(data.grumpkinPkY)
    const grumpkinPrivKey = GrumpkinScalar.fromBuffer(Buffer.from(data.grumpkinPrivKey, "hex"))

    // Sign the approval hash with the Grumpkin key
    const approvalHash = await poseidon2HashWithSeparator(
      [
        BigInt(params.date),
        BigInt(params.txIndex),
        userIdHash.toBigInt(),
        params.tpkMHash.toBigInt(),
      ],
      SPONSOR_ZK_SELECTOR,
    )

    const signature = await this.schnorr.constructSignature(
      approvalHash.toBuffer(),
      grumpkinPrivKey,
    )
    const sigBytes = Array.from(signature.toBuffer())

    // Debug: dump all inputs for comparison with Node.js test fixture
    // Verify signature on TS side before sending to contract
    const grumpkinPubKey = await this.schnorr.computePublicKey(grumpkinPrivKey)
    const sigVerified = await this.schnorr.verifySignature(
      approvalHash.toBuffer(),
      grumpkinPubKey,
      signature,
    )
    console.log(`[SponsorZk] TS-side sig verify: ${sigVerified}`)

    // Also verify the pubkey matches what we'll pass to the contract
    const pubKeyBuf = grumpkinPubKey.toBuffer()
    const computedPkX = Fr.fromBuffer(Buffer.from(pubKeyBuf.subarray(0, 32)))
    const computedPkY = Fr.fromBuffer(Buffer.from(pubKeyBuf.subarray(32, 64)))
    console.log(`[SponsorZk] Pubkey from privkey matches stored: x=${computedPkX.equals(grumpkinPkX)}, y=${computedPkY.equals(grumpkinPkY)}`)

    // Basic round-trip test: sign + verify with a trivial message
    const testMsg = Buffer.alloc(32, 0)
    testMsg[0] = 0x42
    const testKey = GrumpkinScalar.random()
    const testPub = await this.schnorr.computePublicKey(testKey)
    const testSig = await this.schnorr.constructSignature(testMsg, testKey)
    const testVerify = await this.schnorr.verifySignature(testMsg, testPub, testSig)
    console.log(`[SponsorZk] Schnorr round-trip test: ${testVerify}`)
    if (!testVerify) {
      console.error(`[SponsorZk] bb-rn.js Schnorr is BROKEN — basic sign+verify fails!`)
    }

    console.log(`[SponsorZk] === FEE PAYMENT METHOD INPUTS ===`)
    console.log(`[SponsorZk] fpcAddress: ${params.fpcAddress.toString()}`)
    console.log(`[SponsorZk] date: ${params.date}, txIndex: ${params.txIndex}`)
    console.log(`[SponsorZk] userIdHash: ${userIdHash.toString()}`)
    console.log(`[SponsorZk] tpkMHash: ${params.tpkMHash.toString()}`)
    console.log(`[SponsorZk] approvalHash: ${approvalHash.toString()}`)
    console.log(`[SponsorZk] grumpkinPkX: ${grumpkinPkX.toString()}`)
    console.log(`[SponsorZk] grumpkinPkY: ${grumpkinPkY.toString()}`)
    // On-curve check: y^2 == x^3 - 17 (Grumpkin)
    const pkXBig = grumpkinPkX.toBigInt()
    const pkYBig = grumpkinPkY.toBigInt()
    const p = 21888242871839275222246405745257275088548364400416034343698204186575808495617n
    const lhs = (pkYBig * pkYBig) % p
    const rhs = (pkXBig * pkXBig % p * pkXBig % p - 17n + p) % p
    console.log(`[SponsorZk] on-curve check: ${lhs === rhs ? "PASS" : "FAIL"} (lhs=${lhs}, rhs=${rhs})`)
    console.log(`[SponsorZk] sig first8: [${sigBytes.slice(0, 8).join(",")}]`)
    console.log(`[SponsorZk] sig length: ${sigBytes.length}`)
    console.log(`[SponsorZk] vkey fields: ${params.certChainVkey.length}, first: ${params.certChainVkey[0]?.toString()}, last: ${params.certChainVkey[params.certChainVkey.length - 1]?.toString()}`)
    console.log(`[SponsorZk] proof fields: ${params.certChainProof.length}, first: ${params.certChainProof[0]?.toString()}, last: ${params.certChainProof[params.certChainProof.length - 1]?.toString()}`)
    console.log(`[SponsorZk] maxFee: ${params.maxFee}`)
    console.log(`[SponsorZk] === END INPUTS ===`)

    return new ZKAppAttestFeePaymentMethod(
      params.fpcAddress,
      params.gasSettings,
      params.certChainVkey,
      params.certChainProof,
      grumpkinPkX,
      grumpkinPkY,
      sigBytes,
      params.date,
      params.txIndex,
      userIdHash,
      params.maxFee,
    )
  }

  static getUtcDateInt(): number {
    const now = new Date()
    return now.getUTCFullYear() * 10000 + (now.getUTCMonth() + 1) * 100 + now.getUTCDate()
  }
}
