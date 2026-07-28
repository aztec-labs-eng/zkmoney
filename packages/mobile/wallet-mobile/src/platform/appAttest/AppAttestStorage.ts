/**
 * AppAttestStorage — Centralized typed storage for App Attest enrollment data
 * and Sponsor ZK state.
 *
 * Follows the singleton + IStorageAdapter pattern used by AccountStorage
 * and the per-network storages in @obsidion/sdk. Each concern is stored
 * as a single JSON object, strongly typed via interfaces.
 */

import type { IStorageAdapter } from "@obsidion/front-core"
import { SecureGrumpkinKey } from "@obsidion/react-native-keys"
import { getUtcDateInt } from "../fees/dateUtils"
import type { SponsorZkState } from "../fees/SponsorZkService"

// One key per concern — each stores a single JSON object
const KEY_ENROLLMENT = "@obsidion/app-attest/enrollment"
const KEY_SPONSOR_STATE = "@obsidion/sponsor-zk/state"
const KEY_PROOF_CACHE = "@obsidion/sponsor-zk/proof-fields"
const KEY_TX_INDEXES = "@obsidion/sponsor-zk/tx-indexes"
const KEY_TAG_KEY_ID = "@obsidion/app-attest/tag-key-id"
const KEY_ACCOUNT_KEY_ID = "@obsidion/app-attest/account-key-id"
const LEGACY_TAG_KEY = "app_attest_key_id"

export interface AppAttestEnrollment {
  attestKeyId: string
  grumpkinPrivKey?: string // hex — migrated to Keychain; absent after migration
  grumpkinPkX: string // hex Fr
  grumpkinPkY: string // hex Fr
  tpkMHash: string // hex Fr
}

/**
 * Consolidated cert-chain proof cache. The blob is self-describing: the
 * `vkeyHash` pins the proof to the specific circuit version that generated
 * it, and the `vkeyFields` + `publicInputs` remove the need to re-derive
 * them from the bundled circuit on every sponsored transaction.
 */
export interface CachedCertChainProof {
  vkeyHash: string // hex Fr — must match EXPECTED_APP_ATTEST_VKEY_HASH at read time
  vkeyFields: string[] // hex Fr[] — 115 fields
  proofFields: string[] // hex Fr[] — 458 on-chain fields (bb may emit ~500)
  publicInputs: string[] // hex Fr[]
}

export class AppAttestStorage {
  private static instance: AppAttestStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): AppAttestStorage {
    if (!AppAttestStorage.instance) {
      if (!storage) {
        throw new Error("First call to AppAttestStorage.get() requires a storage adapter")
      }
      AppAttestStorage.instance = new AppAttestStorage(storage)
    }
    return AppAttestStorage.instance
  }

  // ============================================================================
  // Enrollment (single JSON object)
  // ============================================================================

  async getEnrollment(): Promise<AppAttestEnrollment | null> {
    const stored = await this.storage.getItem(KEY_ENROLLMENT)
    if (!stored) return null
    try {
      const parsed = JSON.parse(stored) as Partial<AppAttestEnrollment>
      if (
        typeof parsed?.attestKeyId !== "string" ||
        typeof parsed.grumpkinPkX !== "string" ||
        typeof parsed.grumpkinPkY !== "string" ||
        typeof parsed.tpkMHash !== "string"
      ) {
        return null
      }
      return parsed as AppAttestEnrollment
    } catch {
      return null
    }
  }

  async saveEnrollment(data: AppAttestEnrollment): Promise<void> {
    await this.storage.setItem(KEY_ENROLLMENT, JSON.stringify(data))
  }

  async isEnrolled(): Promise<boolean> {
    const data = await this.getEnrollment()
    if (!data) return false
    const keyInKeychain = await SecureGrumpkinKey.grumpkinKeyExists()
    return keyInKeychain
  }

  // ============================================================================
  // Sponsor ZK enrollment state
  // ============================================================================

  async getEnrollmentState(): Promise<SponsorZkState> {
    const val = await this.storage.getItem(KEY_SPONSOR_STATE)
    if (val === "enrolling" || val === "enrolled" || val === "error") return val
    return "idle"
  }

  async setEnrollmentState(state: SponsorZkState): Promise<void> {
    await this.storage.setItem(KEY_SPONSOR_STATE, state)
  }

  // ============================================================================
  // Cert chain proof cache
  // ============================================================================

  async getCachedProof(): Promise<CachedCertChainProof | null> {
    const stored = await this.storage.getItem(KEY_PROOF_CACHE)
    if (!stored) return null
    try {
      const parsed = JSON.parse(stored) as Partial<CachedCertChainProof>
      if (
        typeof parsed?.vkeyHash !== "string" ||
        !Array.isArray(parsed.vkeyFields) ||
        !Array.isArray(parsed.proofFields) ||
        !Array.isArray(parsed.publicInputs)
      ) {
        return null
      }
      return parsed as CachedCertChainProof
    } catch {
      return null
    }
  }

  async setCachedProof(proof: CachedCertChainProof): Promise<void> {
    await this.storage.setItem(KEY_PROOF_CACHE, JSON.stringify(proof))
  }

  // ============================================================================
  // Per-day transaction index
  // ============================================================================

  async getTxIndex(date: number): Promise<number> {
    const stored = await this.storage.getItem(KEY_TX_INDEXES)
    if (!stored) return 0
    try {
      const indexes: Record<string, number> = JSON.parse(stored)
      return indexes[String(date)] ?? 0
    } catch {
      return 0
    }
  }

  /** Persists the tx counter for the current UTC calendar day only (`getUtcDateInt()`). */
  async setTxIndex(index: number): Promise<void> {
    const date = getUtcDateInt()
    const indexes: Record<string, number> = { [String(date)]: index }
    await this.storage.setItem(KEY_TX_INDEXES, JSON.stringify(indexes))
  }

  // ============================================================================
  // Tag attest key (for tag register/update assertions via ENS gateway)
  // ============================================================================

  async getTagKeyId(): Promise<string | null> {
    return this.storage.getItem(KEY_TAG_KEY_ID)
  }

  async saveTagKeyId(keyId: string): Promise<void> {
    await this.storage.setItem(KEY_TAG_KEY_ID, keyId)
  }

  async clearTagKey(): Promise<void> {
    await this.storage.removeItem(KEY_TAG_KEY_ID)
  }

  /**
   * Migrate tag key ID from legacy raw AsyncStorage key to centralized storage.
   * Safe to call multiple times — no-ops if already migrated or no legacy key exists.
   */
  async migrateTagKeyFromAsyncStorage(): Promise<void> {
    const existing = await this.storage.getItem(KEY_TAG_KEY_ID)
    if (existing) return // already migrated

    const legacy = await this.storage.getItem(LEGACY_TAG_KEY)
    if (legacy) {
      await this.storage.setItem(KEY_TAG_KEY_ID, legacy)
      await this.storage.removeItem(LEGACY_TAG_KEY)
    }
  }

  // ============================================================================
  // Account-service attest key (a1 gasless onboarding; distinct from the tag key)
  // ============================================================================

  async getAccountKeyId(): Promise<string | null> {
    return this.storage.getItem(KEY_ACCOUNT_KEY_ID)
  }

  async saveAccountKeyId(keyId: string): Promise<void> {
    await this.storage.setItem(KEY_ACCOUNT_KEY_ID, keyId)
  }

  async clearAccountKey(): Promise<void> {
    await this.storage.removeItem(KEY_ACCOUNT_KEY_ID)
  }

  // ============================================================================
  // Grumpkin key Keychain migration
  // ============================================================================

  /**
   * Migrate grumpkinPrivKey from AsyncStorage enrollment blob to iOS Keychain.
   * Idempotent — no-ops if already migrated or no enrollment exists.
   */
  async migrateGrumpkinKeyToKeychain(): Promise<void> {
    try {
      const stored = await this.storage.getItem(KEY_ENROLLMENT)
      if (!stored) return

      const parsed = JSON.parse(stored) as Record<string, unknown>
      const privKey = parsed.grumpkinPrivKey
      if (typeof privKey !== "string") return

      const alreadyInKeychain = await SecureGrumpkinKey.grumpkinKeyExists()
      if (!alreadyInKeychain) {
        await SecureGrumpkinKey.storeGrumpkinKey(privKey)
      }

      // Always strip privKey from AsyncStorage (handles crash-between recovery)
      delete parsed.grumpkinPrivKey
      await this.storage.setItem(KEY_ENROLLMENT, JSON.stringify(parsed))
    } catch {
      // Non-fatal — migration will retry on next startup
    }
  }

  // ============================================================================
  // Cleanup
  // ============================================================================

  async clearAll(): Promise<void> {
    await this.storage.removeItem(KEY_ENROLLMENT)
    await this.storage.removeItem(KEY_SPONSOR_STATE)
    await this.storage.removeItem(KEY_PROOF_CACHE)
    await this.storage.removeItem(KEY_TX_INDEXES)
    await this.storage.removeItem(KEY_TAG_KEY_ID)
    await this.storage.removeItem(KEY_ACCOUNT_KEY_ID)
    try {
      await SecureGrumpkinKey.deleteGrumpkinKey()
    } catch {}
  }

  static resetForTests(): void {
    if (process.env.NODE_ENV !== "test") {
      throw new Error("AppAttestStorage.resetForTests() is only available in test environments")
    }
    AppAttestStorage.instance = null
  }
}
