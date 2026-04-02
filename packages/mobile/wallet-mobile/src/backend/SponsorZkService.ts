/**
 * SponsorZkService — Orchestrates background App Attest enrollment and
 * per-transaction ZK fee payment method creation.
 *
 * Triggered after account creation. Generates the cert chain proof in the
 * background and caches it. Subsequent transactions use the cached proof
 * with a fresh Schnorr signature via ZKAppAttestFeePaymentMethod.
 */

import { Fr } from "@aztec/foundation/curves/bn254"
import { GasSettings } from "@aztec/stdlib/gas"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

import { AppAttestService } from "./appAttest/AppAttestService"
import { SPONSOR_ZK_SELECTOR } from "./appAttest/appAttestConstants"
import { AppAttestStorage } from "./appAttest/AppAttestStorage"
import type { PackagedCircuit } from "../../modules/noir-prover"
import { ZKAppAttestFeePaymentMethod } from "@obsidion/sdk"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"

export type EnrollmentStage =
  | "generating-key"
  | "attesting"
  | "parsing-attestation"
  | "loading-circuit"
  | "proving"
  | "caching"
  | "complete"

export type SponsorZkState = "idle" | "enrolling" | "enrolled" | "error"

export interface EnrollmentProgress {
  stage: EnrollmentStage
  detail?: string
}

export interface EnrollmentCallbacks {
  onProgress?: (progress: EnrollmentProgress) => void
  onError?: (error: Error) => void
  onComplete?: () => void
}

export class SponsorZkService {
  private appAttest = new AppAttestService()
  private _state: SponsorZkState = "idle"
  private _currentProgress: EnrollmentProgress | null = null
  private enrollmentPromise: Promise<void> | null = null

  constructor() {
    // Check if already enrolled on init
    this.checkEnrollmentState()
  }

  get state(): SponsorZkState {
    return this._state
  }

  get currentProgress(): EnrollmentProgress | null {
    return this._currentProgress
  }

  get isEnrolling(): boolean {
    return this._state === "enrolling"
  }

  private async checkEnrollmentState() {
    const enrolled = await this.appAttest.isEnrolled()
    if (enrolled) {
      this._state = "enrolled"
    }
  }

  async isSupported(): Promise<boolean> {
    return this.appAttest.isSupported()
  }

  async isEnrolled(): Promise<boolean> {
    return this.appAttest.isEnrolled()
  }

  /**
   * Start enrollment in the background. Returns immediately.
   * The proof generation runs asynchronously on the native background thread.
   *
   * Safe to call multiple times — will not restart if already enrolling or enrolled.
   */
  enrollInBackground(
    circuitManifest: PackagedCircuit,
    vk: string,
    callbacks?: EnrollmentCallbacks,
  ): void {
    if (this._state === "enrolling" || this._state === "enrolled") {
      return
    }

    this._state = "enrolling"
    this.enrollmentPromise = this.runEnrollment(circuitManifest, vk, callbacks)
  }

  /**
   * Await enrollment completion (if in progress).
   * Useful for blocking on enrollment if needed.
   */
  async waitForEnrollment(): Promise<void> {
    if (this.enrollmentPromise) {
      await this.enrollmentPromise
    }
  }

  private async runEnrollment(
    circuitManifest: PackagedCircuit,
    vk: string,
    callbacks?: EnrollmentCallbacks,
  ): Promise<void> {
    const emit = (stage: EnrollmentStage, detail?: string) => {
      this._currentProgress = { stage, detail }
      callbacks?.onProgress?.({ stage, detail })
    }

    try {
      // Mark enrollment as in-progress for crash recovery
      await AppAttestStorage.get().setEnrollmentState("enrolling")
      console.log("Enrollment state set to enrolling")

      // The AppAttestService.enroll() handles the full flow internally.
      // We wrap it with progress tracking by splitting into observable steps.
      emit("generating-key")

      // Run the full enrollment (key gen → attest → parse → prove → cache)
      const proofResult = await this.appAttest.enroll(circuitManifest, vk)
      console.log(
        `Enrollment completed: ${proofResult.proof.length} proof fields, ${proofResult.publicInputs.length} public inputs`,
      )

      // // Dump proof for fixture extraction
      // console.log("=== PROOF_FIXTURE_START ===")
      // console.log(
      //   JSON.stringify({
      //     proof: proofResult.proof.map((f) => f.toString()),
      //     publicInputs: proofResult.publicInputs.map((f) => f.toString()),
      //   }),
      // )
      // console.log("=== PROOF_FIXTURE_END ===")

      // Cache proof fields for per-transaction use
      await this.cacheProofFields(proofResult.proof)

      emit("complete")
      this._state = "enrolled"
      await AppAttestStorage.get().setEnrollmentState("enrolled")

      callbacks?.onComplete?.()
    } catch (error) {
      this._state = "error"
      this._currentProgress = null
      await AppAttestStorage.get().setEnrollmentState("error")

      const err = error instanceof Error ? error : new Error(String(error))
      callbacks?.onError?.(err)
      console.error("[SponsorZkService] Enrollment failed:", err.message)
    } finally {
      this.enrollmentPromise = null
    }
  }

  /**
   * Create a ZK App Attest fee payment method for a transaction.
   * Loads cached enrollment data, signs with Grumpkin key, returns payment method.
   *
   * @throws if not enrolled
   */
  async createFeePaymentMethod(params: {
    fpcAddress: AztecAddress
    gasSettings: GasSettings
    tpkMHash: Fr
    certChainVkey: Fr[]
    certChainProof: Fr[]
    maxFee?: bigint
  }): Promise<ZKAppAttestFeePaymentMethod> {
    if (this._state !== "enrolled") {
      const enrolled = await this.isEnrolled()
      if (!enrolled) {
        throw new Error("SponsorZkService: Not enrolled. Cannot create fee payment method.")
      }
      this._state = "enrolled"
    }

    const date = SponsorZkService.getUtcDateInt()
    const txIndex = await this.getAndIncrementTxIndex(date)

    return this.appAttest.createFeePaymentMethod({
      ...params,
      date,
      txIndex,
    })
  }

  // /**
  //  * BYPASS: Create fee payment method using fixture data directly.
  //  * TODO: Remove once cache round-trip is verified working.
  //  */
  // async createFeePaymentMethodWithFixture(params: {
  //   fpcAddress: AztecAddress
  //   gasSettings: GasSettings
  //   tpkMHash: Fr
  //   certChainVkey: Fr[]
  //   certChainProof: Fr[]
  //   grumpkinPkX: Fr
  //   grumpkinPkY: Fr
  //   userIdHash: Fr
  //   grumpkinPrivKey: string
  //   maxFee?: bigint
  // }): Promise<ZKAppAttestFeePaymentMethod> {
  //   const date = SponsorZkService.getUtcDateInt()
  //   const txIndex = await this.getAndIncrementTxIndex(date)
  //   console.log(`[SponsorZk] BYPASS createFeePaymentMethod: date=${date}, txIndex=${txIndex}`)

  //   const grumpkinPrivKey = GrumpkinScalar.fromBuffer(Buffer.from(params.grumpkinPrivKey, "hex"))
  //   const schnorr = new Schnorr()

  //   console.log(`[SponsorZk] BYPASS approvalHash inputs: date=${date}, txIndex=${txIndex}`)
  //   console.log(`[SponsorZk] BYPASS userIdHash=${params.userIdHash.toString()}`)
  //   console.log(`[SponsorZk] BYPASS tpkMHash=${params.tpkMHash.toString()}`)
  //   console.log(
  //     `[SponsorZk] BYPASS separator=${SPONSOR_ZK_SELECTOR} (0x${SPONSOR_ZK_SELECTOR.toString(16)})`,
  //   )

  //   const approvalHash = await poseidon2HashWithSeparator(
  //     [BigInt(date), BigInt(txIndex), params.userIdHash.toBigInt(), params.tpkMHash.toBigInt()],
  //     SPONSOR_ZK_SELECTOR,
  //   )
  //   console.log(`[SponsorZk] BYPASS approvalHash=${approvalHash.toString()}`)

  //   const signature = await schnorr.constructSignature(approvalHash.toBuffer(), grumpkinPrivKey)
  //   const sigBytes = Array.from(signature.toBuffer())
  //   console.log(`[SponsorZk] BYPASS signature first4=[${sigBytes.slice(0, 4)}]`)
  //   console.log(`[SponsorZk] BYPASS grumpkinPkX=${params.grumpkinPkX.toString()}`)
  //   console.log(`[SponsorZk] BYPASS grumpkinPkY=${params.grumpkinPkY.toString()}`)

  //   return new ZKAppAttestFeePaymentMethod(
  //     params.fpcAddress,
  //     params.gasSettings,
  //     params.certChainVkey,
  //     params.certChainProof,
  //     params.grumpkinPkX,
  //     params.grumpkinPkY,
  //     sigBytes,
  //     date,
  //     txIndex,
  //     params.userIdHash,
  //     params.maxFee,
  //   )
  // }

  /**
   * Get the next transaction index for today and increment.
   * Resets to 0 on new day. Max 20 per day (enforced on-chain).
   */
  private async getAndIncrementTxIndex(date: number): Promise<number> {
    const storage = AppAttestStorage.get()
    const txIndex = await storage.getTxIndex(date)

    if (txIndex >= 20) {
      throw new Error("Daily transaction limit reached (20). Try again tomorrow.")
    }

    await storage.setTxIndex(date, txIndex + 1)
    return txIndex
  }

  /**
   * Check if enrollment was interrupted (crash recovery).
   * Call on app startup to detect incomplete enrollments.
   */
  async checkAndRecoverEnrollment(): Promise<boolean> {
    const storage = AppAttestStorage.get()
    const state = await storage.getEnrollmentState()
    if (state === "enrolling") {
      console.warn("[SponsorZkService] Detected interrupted enrollment, clearing state")
      await storage.setEnrollmentState("idle")
      this._state = "idle"
      return true
    }
    if (state === "enrolled") {
      this._state = "enrolled"
    }
    return false
  }

  /**
   * Load the cached cert chain proof as Fr[] (500 Fields).
   * Returns null if no proof is cached.
   */
  async loadCachedProof(): Promise<Fr[] | null> {
    const hexFields = await AppAttestStorage.get().getCachedProofFields()
    if (!hexFields) return null

    try {
      return hexFields.map((hex) => Fr.fromHexString(hex))
    } catch {
      console.warn("[SponsorZkService] Failed to parse cached proof")
      return null
    }
  }

  /**
   * Cache the cert chain proof fields for later use.
   * Called after successful proof generation during enrollment.
   */
  async cacheProofFields(proofFields: Fr[]): Promise<void> {
    // Store as 0x-prefixed hex strings to match Fr.fromHexString() expectations
    const hexFields = proofFields.map((f) => "0x" + f.toBuffer().toString("hex"))
    await AppAttestStorage.get().setCachedProofFields(hexFields)
  }

  /**
   * Reset enrollment state (for testing or re-enrollment).
   */
  async reset(): Promise<void> {
    this._state = "idle"
    this._currentProgress = null
    this.enrollmentPromise = null
    await AppAttestStorage.get().setEnrollmentState("idle")
  }

  static getUtcDateInt(): number {
    const now = new Date()
    return now.getUTCFullYear() * 10000 + (now.getUTCMonth() + 1) * 100 + now.getUTCDate()
  }
}
