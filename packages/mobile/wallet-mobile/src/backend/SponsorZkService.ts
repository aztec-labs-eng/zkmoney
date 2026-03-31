/**
 * SponsorZkService — Orchestrates background App Attest enrollment and
 * per-transaction ZK fee payment method creation.
 *
 * Triggered after account creation. Generates the cert chain proof in the
 * background and caches it. Subsequent transactions use the cached proof
 * with a fresh Schnorr signature via ZKAppAttestFeePaymentMethod.
 */

import { Fr } from "@aztec/aztec.js/fields"
import { GasSettings } from "@aztec/stdlib/gas"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

import { AppAttestService } from "./AppAttestService"
import { AppAttestStorage } from "./AppAttestStorage"
import type { PackagedCircuit } from "../../modules/noir-prover"
import { ZKAppAttestFeePaymentMethod } from "@obsidion/sdk"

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
      const proof = await this.appAttest.enroll(circuitManifest, vk)
      console.log("Enrollment completed")
      console.log("Proof:", proof)
      // TODO: After enrollment, parse the raw proof hex from AppAttestService
      // into 500 Fr fields and cache via this.cacheProofFields().
      // The raw proof from NoirModule is a hex string; it needs to be split
      // into 32-byte chunks matching the on-chain recursive verifier's format.
      // This parsing should match the format produced by `bb prove --output_format json`.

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
    const hexFields = proofFields.map((f) => f.toString())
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
