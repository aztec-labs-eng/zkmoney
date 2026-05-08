/**
 * SponsorZkService — Orchestrates background App Attest enrollment and
 * per-transaction ZK fee payment method creation.
 *
 * Triggered after account creation. Generates the cert chain proof in the
 * background and caches it. Subsequent transactions use the cached proof
 * with a fresh Schnorr signature via ZKAppAttestFeePaymentMethod.
 */

import { Fr } from "@aztec/foundation/curves/bn254"
import type { GasSettings } from "@aztec/stdlib/gas"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import type { Fieldable } from "@aztec/foundation/serialize"

import { AppAttestService, type TaggingPublicKey } from "../appAttest/AppAttestService"
import { AppAttestStorage } from "../appAttest/AppAttestStorage"
import { EXPECTED_APP_ATTEST_VKEY_HASH, getAppAttestVkey } from "../appAttest/appAttestCircuit"
import type { PackagedCircuit, ProofResult } from "../../../modules/noir-prover"
import { ZKAppAttestFeePaymentMethod } from "@obsidion/sdk"
import { getUtcDateInt } from "./dateUtils"

export interface LoadedCachedProof {
  vkeyFields: Fr[]
  proofFields: Fr[]
  publicInputs: Fr[]
}

function frToHex(f: Fr): string {
  return "0x" + f.toBuffer().toString("hex")
}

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
    taggingPublicKey: TaggingPublicKey,
    callbacks?: EnrollmentCallbacks,
  ): void {
    if (this._state === "enrolling" || this._state === "enrolled") {
      return
    }

    this._state = "enrolling"
    this.enrollmentPromise = this.runEnrollment(circuitManifest, vk, taggingPublicKey, callbacks)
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
    taggingPublicKey: TaggingPublicKey,
    callbacks?: EnrollmentCallbacks,
  ): Promise<void> {
    const emit = (stage: EnrollmentStage, detail?: string) => {
      this._currentProgress = { stage, detail }
      callbacks?.onProgress?.({ stage, detail })
    }

    try {
      // Mark enrollment as in-progress for crash recovery
      await AppAttestStorage.get().setEnrollmentState("enrolling")

      // The AppAttestService.enroll() handles the full flow internally.
      // We wrap it with progress tracking by splitting into observable steps.
      emit("generating-key")

      // Run the full enrollment (key gen → attest → parse → prove → cache)
      const proofResult = await this.appAttest.enroll(circuitManifest, vk, taggingPublicKey)

      // Cache the consolidated proof blob (vkey + proof + publicInputs)
      await this.cacheProof(proofResult)

      emit("complete")
      this._state = "enrolled"
      await AppAttestStorage.get().setEnrollmentState("enrolled")

      callbacks?.onComplete?.()
      console.log("[SponsorZkService] Enrollment complete")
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
    certChainPublicInputs: Fr[]
  }): Promise<ZKAppAttestFeePaymentMethod> {
    if (this._state !== "enrolled") {
      const enrolled = await this.isEnrolled()
      if (!enrolled) {
        throw new Error("SponsorZkService: Not enrolled. Cannot create fee payment method.")
      }
      this._state = "enrolled"
    }

    const { date, txIndex } = await this.getAndIncrementTxIndex()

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
  private async getAndIncrementTxIndex(): Promise<{ date: number; txIndex: number }> {
    const storage = AppAttestStorage.get()
    const date = getUtcDateInt()
    const txIndex = await storage.getTxIndex(date)

    if (txIndex >= 20) {
      throw new Error("Daily transaction limit reached (20). Try again tomorrow.")
    }

    if (getUtcDateInt() !== date) {
      throw new Error(
        "SponsorZkService: UTC day changed while updating tx index; retry the operation.",
      )
    }

    await storage.setTxIndex(txIndex + 1)
    return { date, txIndex }
  }

  /**
   * Check if enrollment was interrupted, or if the cached proof belongs to
   * a stale circuit version. Call on app startup. Returns true when any
   * recovery action was taken (caller may want to log / schedule re-enroll).
   */
  async checkAndRecoverEnrollment(): Promise<boolean> {
    const storage = AppAttestStorage.get()

    // Migrate Grumpkin private key from AsyncStorage to Keychain (idempotent)
    await storage.migrateGrumpkinKeyToKeychain()

    // Detect a proof cache bound to a different circuit version (e.g. app upgrade
    // shipped a new vkey). Clear everything so auto-enroll regenerates silently.
    const cached = await storage.getCachedProof()
    if (cached && cached.vkeyHash !== EXPECTED_APP_ATTEST_VKEY_HASH) {
      console.warn(
        "[SponsorZkService] Cached proof vkeyHash does not match current circuit; clearing.",
      )
      await storage.clearAll()
      this._state = "idle"
      return true
    }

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
   * Load the cached cert-chain proof bundle (vkey + proof + publicInputs)
   * and validate its vkey hash against the current circuit version.
   *
   * Returns null when:
   *   - no cache exists yet, or
   *   - the cache is malformed, or
   *   - the cache was generated against a different circuit version.
   *
   * On version mismatch the cache is cleared so the auto-enroll loop picks
   * it up and silently regenerates.
   */
  async loadCachedProof(expectedTpkMHash?: Fr): Promise<LoadedCachedProof | null> {
    const storage = AppAttestStorage.get()
    const cached = await storage.getCachedProof()
    if (!cached) return null

    if (cached.vkeyHash !== EXPECTED_APP_ATTEST_VKEY_HASH) {
      console.warn("[SponsorZkService] Cached proof vkeyHash mismatch; clearing for re-enrollment.")
      await storage.clearAll()
      this._state = "idle"
      return null
    }

    const parsed = this.parseCachedProof(cached)
    if (!parsed) {
      await storage.clearAll()
      this._state = "idle"
      return null
    }

    if (expectedTpkMHash && frToHex(parsed.publicInputs[3]!) !== frToHex(expectedTpkMHash)) {
      console.warn("[SponsorZkService] Cached proof tpk_m_hash mismatch; clearing.")
      await storage.clearAll()
      this._state = "idle"
      return null
    }

    return parsed
  }

  private parseCachedProof(cached: {
    vkeyFields: string[]
    proofFields: string[]
    publicInputs: string[]
  }): LoadedCachedProof | null {
    try {
      if (cached.publicInputs.length !== 4) {
        console.warn("[SponsorZkService] Cached proof has stale public inputs")
        return null
      }
      return {
        vkeyFields: cached.vkeyFields.map((h) => Fr.fromHexString(h)),
        proofFields: cached.proofFields.map((h) => Fr.fromHexString(h)),
        publicInputs: cached.publicInputs.map((h) => Fr.fromHexString(h)),
      }
    } catch {
      console.warn("[SponsorZkService] Failed to parse cached proof")
      return null
    }
  }

  /**
   * Persist the consolidated cert-chain proof bundle. Called after successful
   * proof generation during enrollment. Fails loudly if the bundled vkey
   * does not hash to EXPECTED_APP_ATTEST_VKEY_HASH — this prevents shipping
   * a constant that's out of sync with the bundled circuit.
   */
  async cacheProof(proofResult: ProofResult): Promise<void> {
    if (proofResult.publicInputs.length !== 4) {
      throw new Error("SponsorZkService: cert-chain proof must expose 4 public inputs.")
    }

    const vkeyFields = getAppAttestVkey()
    const vkeyHashFr = await poseidon2Hash(vkeyFields as unknown as Fieldable[])
    const vkeyHash = frToHex(vkeyHashFr)

    if (vkeyHash !== EXPECTED_APP_ATTEST_VKEY_HASH) {
      throw new Error(
        `SponsorZkService: bundled vkey hash mismatch.\n` +
          `  Computed: ${vkeyHash}\n` +
          `  Expected: ${EXPECTED_APP_ATTEST_VKEY_HASH}\n` +
          `Update EXPECTED_APP_ATTEST_VKEY_HASH in appAttestCircuit.ts and rebuild.`,
      )
    }

    await AppAttestStorage.get().setCachedProof({
      vkeyHash,
      vkeyFields: vkeyFields.map(frToHex),
      proofFields: proofResult.proof.map(frToHex),
      publicInputs: proofResult.publicInputs.map(frToHex),
    })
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
}
