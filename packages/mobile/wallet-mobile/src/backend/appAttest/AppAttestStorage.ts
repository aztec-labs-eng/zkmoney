/**
 * AppAttestStorage — Centralized typed storage for App Attest enrollment data
 * and Sponsor ZK state.
 *
 * Follows the singleton + IStorageAdapter pattern used by IdentityStorage,
 * AccountStorage, etc. Each concern is stored as a single JSON object,
 * strongly typed via interfaces.
 */

import type { IStorageAdapter } from "@obsidion/front-core"
import type { SponsorZkState } from "../fees/SponsorZkService"

// One key per concern — each stores a single JSON object
const KEY_ENROLLMENT = "@obsidion/app-attest/enrollment"
const KEY_SPONSOR_STATE = "@obsidion/sponsor-zk/state"
const KEY_PROOF_CACHE = "@obsidion/sponsor-zk/proof-fields"
const KEY_TX_INDEXES = "@obsidion/sponsor-zk/tx-indexes"
const KEY_TAG_KEY_ID = "@obsidion/app-attest/tag-key-id"
const LEGACY_TAG_KEY = "app_attest_key_id"

// Sender-discovery v2 (PRIVACY_REFACTOR_PLAN_V2.md §9.1). Two slots:
//   - active : the confirmed enrollment (generateAssertion uses this)
//   - pending: bytes attested but not yet confirmed by the server (for lost-
//              response retries and in-flight rotation)
//
// The two-slot design is load-bearing — it prevents rotation-in-progress
// from stomping the still-valid active key before the new one is confirmed.
const KEY_SD_ACTIVE = "@obsidion/sender-discovery/active"
const KEY_SD_PENDING = "@obsidion/sender-discovery/pending"

export interface AppAttestEnrollment {
  attestKeyId: string
  grumpkinPrivKey: string // hex
  grumpkinPkX: string // hex Fr
  grumpkinPkY: string // hex Fr
  userIdHash: string // hex Fr
  certChainVkey: string[] // hex Fr[]
  vkeyHash: string // hex Fr — Poseidon2 hash of vkey fields, must match FPC constructor arg
}

/**
 * A confirmed sender-discovery enrollment — the server has acknowledged
 * the attestation and issued an `expiresAt`. This is what
 * `generateAssertion()` signs under.
 */
export interface ActiveSenderDiscoveryEnrollment {
  /** App Attest keyId as returned by `DCAppAttestService.generateKey`. Canonical
   *  form per §B.6: standard Base64 with padding, 44 chars. */
  appAttestKeyId: string
  /** Base64 attestation blob as returned by `DCAppAttestService.attestKey`. */
  attestationBlob: string
  /** Network the attestation was bound to (§C.0). */
  network: "sandbox" | "testnet" | "mainnet"
  /** App version the attestation was bound to (§C.0). */
  appVersion: string
  /** Server-provided expiry, Unix seconds. Drives the rotation timer. */
  expiresAt: number
}

/**
 * A pending enrollment whose bytes we've persisted BEFORE the POST (§4.1
 * client contract). Replayed on subsequent `register()` calls so a lost
 * response or transient server error doesn't orphan the attestation.
 *
 * Replay is ONLY valid when the stored `network` + `appVersion` match the
 * current service config — otherwise the bytes are cryptographically bound
 * to stale context and the server returns `401 bad_signature`. The service
 * checks this explicitly and clears stale pending state.
 */
export interface PendingSenderDiscoveryEnrollment {
  appAttestKeyId: string
  attestationBlob: string
  network: "sandbox" | "testnet" | "mainnet"
  appVersion: string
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
      return JSON.parse(stored) as AppAttestEnrollment
    } catch {
      return null
    }
  }

  async saveEnrollment(data: AppAttestEnrollment): Promise<void> {
    await this.storage.setItem(KEY_ENROLLMENT, JSON.stringify(data))
  }

  async isEnrolled(): Promise<boolean> {
    const data = await this.storage.getItem(KEY_ENROLLMENT)
    return data !== null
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

  async getCachedProofFields(): Promise<string[] | null> {
    const stored = await this.storage.getItem(KEY_PROOF_CACHE)
    if (!stored) return null
    try {
      return JSON.parse(stored) as string[]
    } catch {
      return null
    }
  }

  async setCachedProofFields(hexFields: string[]): Promise<void> {
    const json = JSON.stringify(hexFields)
    await this.storage.setItem(KEY_PROOF_CACHE, json)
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

  async setTxIndex(date: number, index: number): Promise<void> {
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
  // Sender-discovery v2 enrollment (§9.1 — two-slot active/pending model)
  // ============================================================================

  async getSenderDiscoveryActive(): Promise<ActiveSenderDiscoveryEnrollment | null> {
    const stored = await this.storage.getItem(KEY_SD_ACTIVE)
    if (!stored) return null
    try {
      return JSON.parse(stored) as ActiveSenderDiscoveryEnrollment
    } catch {
      return null
    }
  }

  async saveSenderDiscoveryActive(data: ActiveSenderDiscoveryEnrollment): Promise<void> {
    await this.storage.setItem(KEY_SD_ACTIVE, JSON.stringify(data))
  }

  async clearSenderDiscoveryActive(): Promise<void> {
    await this.storage.removeItem(KEY_SD_ACTIVE)
  }

  async getSenderDiscoveryPending(): Promise<PendingSenderDiscoveryEnrollment | null> {
    const stored = await this.storage.getItem(KEY_SD_PENDING)
    if (!stored) return null
    try {
      return JSON.parse(stored) as PendingSenderDiscoveryEnrollment
    } catch {
      return null
    }
  }

  async saveSenderDiscoveryPending(data: PendingSenderDiscoveryEnrollment): Promise<void> {
    await this.storage.setItem(KEY_SD_PENDING, JSON.stringify(data))
  }

  async clearSenderDiscoveryPending(): Promise<void> {
    await this.storage.removeItem(KEY_SD_PENDING)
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
    await this.storage.removeItem(KEY_SD_ACTIVE)
    await this.storage.removeItem(KEY_SD_PENDING)
  }
}
