/**
 * AppAttestService — Manages device enrollment and per-transaction
 * ZK fee payment using Apple App Attest + Noir cert chain proofs.
 *
 * Enrollment (once per device):
 *   1. Generate random Grumpkin keypair
 *   2. Embed Grumpkin pubkey in client_data
 *   3. Call AppAttestModule.attestKey() to bind it to Apple attestation
 *   4. Parse attestation → build circuit inputs → generate UltraHonk proof
 *   5. Cache proof + keys
 *
 * Per-transaction:
 *   1. Load cached proof + Grumpkin private key
 *   2. Schnorr-sign approval hash
 *   3. Construct ZKAppAttestFeePaymentMethod
 */

import AsyncStorage from "@react-native-async-storage/async-storage"
import { Fr } from "@aztec/aztec.js/fields"
import { GasSettings } from "@aztec/stdlib/gas"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"

import AppAttestModule from "../../modules/app-attest-module"
import { setupCircuit, generateProof, clearCircuit } from "../../modules/noir-prover"
import type { PackagedCircuit } from "../../modules/noir-prover"

import { ZKAppAttestFeePaymentMethod } from "@obsidion/aztec-contracts/feePaymentMethod/zk_app_attest_fee_payment_method"

import { SPONSOR_ZK_SELECTOR } from "./appAttestConstants"
import {
  parseAppleKeyAttestation,
  buildClientData,
  buildCircuitInputs,
} from "./appAttestUtils"

// AsyncStorage keys
const STORAGE_PREFIX = "@obsidion/app-attest"
const KEY_ENROLLED = `${STORAGE_PREFIX}/enrolled`
const KEY_GRUMPKIN_PRIV = `${STORAGE_PREFIX}/grumpkin-priv`
const KEY_GRUMPKIN_PK_X = `${STORAGE_PREFIX}/grumpkin-pk-x`
const KEY_GRUMPKIN_PK_Y = `${STORAGE_PREFIX}/grumpkin-pk-y`
const KEY_USER_ID_HASH = `${STORAGE_PREFIX}/user-id-hash`
const KEY_CERT_CHAIN_PROOF = `${STORAGE_PREFIX}/cert-chain-proof`
const KEY_CERT_CHAIN_VKEY = `${STORAGE_PREFIX}/cert-chain-vkey`
const KEY_ATTEST_KEY_ID = `${STORAGE_PREFIX}/attest-key-id`

interface EnrollmentData {
  grumpkinPrivKey: string // hex
  grumpkinPkX: string // hex Fr
  grumpkinPkY: string // hex Fr
  userIdHash: string // hex Fr
  certChainProof: string[] // hex Fr[]
  certChainVkey: string[] // hex Fr[]
}

export class AppAttestService {
  private schnorr = new Schnorr()
  private enrollmentData: EnrollmentData | null = null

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
    const enrolled = await AsyncStorage.getItem(KEY_ENROLLED)
    return enrolled === "true"
  }

  /**
   * Perform device enrollment:
   * Generate Grumpkin key → App Attest → generate cert chain proof → cache.
   *
   * @param circuitManifest The compiled app_attest_chain circuit JSON manifest
   * @param vk Base64-encoded verification key
   */
  async enroll(circuitManifest: PackagedCircuit, vk: string): Promise<void> {
    // 1. Generate random Grumpkin keypair
    const grumpkinPrivKey = GrumpkinScalar.random()
    const grumpkinPubKey = await this.schnorr.computePublicKey(grumpkinPrivKey)
    const pubKeyBuf = grumpkinPubKey.toBuffer()
    const grumpkinPkX = pubKeyBuf.subarray(0, 32)
    const grumpkinPkY = pubKeyBuf.subarray(32, 64)

    // 2. Build client_data with Grumpkin pubkey
    const clientData = buildClientData(
      new Uint8Array(grumpkinPkX),
      new Uint8Array(grumpkinPkY),
    )

    // 3. Hash client_data for App Attest
    const clientDataHashBuffer = await crypto.subtle.digest("SHA-256", clientData)
    const clientDataHashB64 = btoa(
      String.fromCharCode(...new Uint8Array(clientDataHashBuffer)),
    )

    // 4. Generate App Attest key and attestation
    const keyId = await AppAttestModule.generateKey()
    const attestationB64 = await AppAttestModule.attestKey(keyId, clientDataHashB64)

    // 5. Parse attestation and build circuit inputs
    const attestation = parseAppleKeyAttestation(attestationB64)
    const inputs = buildCircuitInputs(attestation, clientData)

    // 6. Generate UltraHonk proof
    const circuitId = await setupCircuit(circuitManifest)
    const { proofWithPublicInputs } = await generateProof(inputs, circuitId, vk)
    await clearCircuit(circuitId)

    // 7. Compute userIdHash = SHA256(P256 uncompressed pubkey from credential cert)
    // The credential cert's public key identifies this device
    const credentialDer = attestation.attStmt.x5c[0]!
    const { getPublicKeyCoordinates } = await import("./appAttestUtils")
    const [credPkX, credPkY] = getPublicKeyCoordinates(credentialDer)
    const p256Uncompressed = new Uint8Array(1 + 32 + 32)
    p256Uncompressed[0] = 0x04
    p256Uncompressed.set(credPkX.slice(0, 32), 1)
    p256Uncompressed.set(credPkY.slice(0, 32), 33)
    const userIdDigest = await crypto.subtle.digest("SHA-256", p256Uncompressed)
    const userIdHash = Fr.fromBufferReduce(Buffer.from(userIdDigest))

    // 8. Parse proof into Field arrays for storage
    // The proof is a hex string; we need to split it into 500 Fields (32 bytes each)
    const proofHex = proofWithPublicInputs
    const proofFields: string[] = []
    // Skip the first 8 hex chars (4 bytes header) and public inputs
    // For now, store the raw proof hex — the ZKAppAttestFeePaymentMethod
    // will need the proof parsed into Fields by the caller
    const certChainProof = proofHex

    // 9. Cache everything
    const grumpkinPkXFr = Fr.fromBuffer(Buffer.from(grumpkinPkX))
    const grumpkinPkYFr = Fr.fromBuffer(Buffer.from(grumpkinPkY))

    const data: EnrollmentData = {
      grumpkinPrivKey: grumpkinPrivKey.toBuffer().toString("hex"),
      grumpkinPkX: grumpkinPkXFr.toString(),
      grumpkinPkY: grumpkinPkYFr.toString(),
      userIdHash: userIdHash.toString(),
      certChainProof: [certChainProof], // raw hex proof — to be parsed later
      certChainVkey: [vk], // base64 vkey — to be parsed later
    }

    await AsyncStorage.multiSet([
      [KEY_ENROLLED, "true"],
      [KEY_ATTEST_KEY_ID, keyId],
      [KEY_GRUMPKIN_PRIV, data.grumpkinPrivKey],
      [KEY_GRUMPKIN_PK_X, data.grumpkinPkX],
      [KEY_GRUMPKIN_PK_Y, data.grumpkinPkY],
      [KEY_USER_ID_HASH, data.userIdHash],
      [KEY_CERT_CHAIN_PROOF, JSON.stringify(data.certChainProof)],
      [KEY_CERT_CHAIN_VKEY, JSON.stringify(data.certChainVkey)],
    ])

    this.enrollmentData = data
  }

  /**
   * Load cached enrollment data from storage.
   */
  private async loadEnrollmentData(): Promise<EnrollmentData> {
    if (this.enrollmentData) return this.enrollmentData

    const results = await AsyncStorage.multiGet([
      KEY_GRUMPKIN_PRIV,
      KEY_GRUMPKIN_PK_X,
      KEY_GRUMPKIN_PK_Y,
      KEY_USER_ID_HASH,
      KEY_CERT_CHAIN_PROOF,
      KEY_CERT_CHAIN_VKEY,
    ])

    const [privHex, pkXHex, pkYHex, uidHex, proofJson, vkeyJson] = results.map(
      ([, v]) => v,
    )

    if (!privHex || !pkXHex || !pkYHex || !uidHex || !proofJson || !vkeyJson) {
      throw new Error("AppAttestService: Not enrolled. Call enroll() first.")
    }

    this.enrollmentData = {
      grumpkinPrivKey: privHex,
      grumpkinPkX: pkXHex,
      grumpkinPkY: pkYHex,
      userIdHash: uidHex,
      certChainProof: JSON.parse(proofJson),
      certChainVkey: JSON.parse(vkeyJson),
    }

    return this.enrollmentData
  }

  /**
   * Create a ZK App Attest fee payment method for a transaction.
   *
   * @param fpcAddress ObsidionFPC contract address
   * @param gasSettings Gas settings for the transaction
   * @param tpkMHash Poseidon2 hash of the sender's master tagging public key
   * @param date UTC date as YYYYMMDD integer
   * @param txIndex 0-based transaction index within the daily window
   * @param certChainVkey Pre-parsed verification key (115 Fields)
   * @param certChainProof Pre-parsed proof (500 Fields)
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
    const grumpkinPrivKey = GrumpkinScalar.fromBuffer(
      Buffer.from(data.grumpkinPrivKey, "hex"),
    )

    // Sign the approval hash with the derived Grumpkin key
    const approvalHash = await poseidon2HashWithSeparator(
      [BigInt(params.date), BigInt(params.txIndex), userIdHash, params.tpkMHash],
      SPONSOR_ZK_SELECTOR,
    )

    const signature = await this.schnorr.constructSignature(
      approvalHash.toBuffer(),
      grumpkinPrivKey,
    )
    const sigBytes = Array.from(signature.toBuffer())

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

  /**
   * Get the current UTC date as a YYYYMMDD integer.
   */
  static getUtcDateInt(): number {
    const now = new Date()
    return (
      now.getUTCFullYear() * 10000 +
      (now.getUTCMonth() + 1) * 100 +
      now.getUTCDate()
    )
  }
}
