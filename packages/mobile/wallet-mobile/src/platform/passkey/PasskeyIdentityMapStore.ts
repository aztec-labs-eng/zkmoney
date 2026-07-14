import { SecurePasskeyIdentityMap } from "@obsidion/react-native-keys"
import type { PrfSlot } from "./mskPrf"

export interface PasskeyIdentityEntry {
  usertag: string
  l2Address: string
  /**
   * Uncompressed P-256 credential public key (x || y, 128 lowercase hex
   * chars, no 0x). Lets login recover the pubkey with a single passkey
   * assertion instead of two — signature recovery yields two candidates and
   * this picks the right one. Absent on entries written before it existed.
   */
  pubkey?: string
  /**
   * Which WebAuthn PRF slot this credential's MSK derives from, decided from
   * the provider AAGUID at create. LOAD-BEARING for recovery: GPM credentials
   * MUST derive from `second`. Absent on pre-fix credentials (default `first`
   * at recover, guarded by the address check).
   */
  prfSlot?: PrfSlot
  /** Provider AAGUID the slot was chosen from (lets a missing slot be recomputed). */
  prfAaguid?: string
  /**
   * True only for the root onboarding credential whose PRF reproduces the
   * account MSK. Rotated signing credentials are `false` and are refused for
   * MSK recovery.
   */
  isMskRoot?: boolean
  /**
   * Which authenticator created this credential. Drives recovery dispatch
   * (`getSecurityKey` vs `getPlatformKey`) and the slot decision. Absent on
   * credentials written before it existed (treated as `"platform"`).
   */
  authenticatorType?: "platform" | "security-key"
  updatedAt: number
}

interface PasskeyIdentityMapDocument {
  version: 1
  entries: Record<string, PasskeyIdentityEntry>
}

/**
 * Raw string persistence for the identity map — the native iCloud-synced
 * Keychain item in production, injectable for tests.
 */
export interface IPasskeyIdentityMapBackend {
  storePasskeyIdentityMap(json: string): Promise<void>
  loadPasskeyIdentityMap(): Promise<string | null>
}

const EMPTY_DOCUMENT: PasskeyIdentityMapDocument = { version: 1, entries: {} }

/** Lowercase, no 0x prefix; undefined for absent/empty values. */
function normalizePubkeyHex(pubkey: string | undefined): string | undefined {
  if (!pubkey) return undefined
  const stripped = pubkey.startsWith("0x") ? pubkey.slice(2) : pubkey
  return stripped ? stripped.toLowerCase() : undefined
}

/**
 * Synced Keychain map: passkey credentialId -> { usertag, l2Address }.
 *
 * The single JSON document lives in an iCloud-synced Keychain item, so it
 * survives app reinstall and appears on other devices signed into the same
 * Apple account. It is a recovery breadcrumb, not a source of truth — the
 * ENS gateway remains authoritative for tag ownership.
 *
 * Cross-device concurrency is last-writer-wins on the whole document (writes
 * only happen at onboarding / tag changes, so collisions are not a practical
 * concern). In-process writes are serialized through `writeQueue`.
 */
export class PasskeyIdentityMapStore {
  private static instance: PasskeyIdentityMapStore | undefined

  static get(): PasskeyIdentityMapStore {
    if (!PasskeyIdentityMapStore.instance) {
      PasskeyIdentityMapStore.instance = new PasskeyIdentityMapStore(SecurePasskeyIdentityMap)
    }
    return PasskeyIdentityMapStore.instance
  }

  private writeQueue: Promise<void> = Promise.resolve()

  constructor(private readonly backend: IPasskeyIdentityMapBackend) {}

  /**
   * Merge-write one credential's identity. Fields absent from the patch keep
   * their previous value (preservation is centralized HERE, not in callers), so
   * the slot/AAGUID written at account creation survive a later tag-claim
   * breadcrumb upsert and vice versa. (Note: this only protects against the
   * same-device read-modify-write race; a stale device can still clobber the
   * whole document via iCloud last-writer-wins — the recover-time address check
   * is the backstop for that.)
   */
  async upsert(
    credentialId: string,
    patch: {
      usertag?: string
      l2Address?: string
      pubkey?: string
      prfSlot?: PrfSlot
      prfAaguid?: string
      isMskRoot?: boolean
      authenticatorType?: "platform" | "security-key"
    },
  ): Promise<void> {
    const task = this.writeQueue.then(async () => {
      const doc = await this.read()
      const previous = doc.entries[credentialId]
      const pubkey = normalizePubkeyHex(patch.pubkey) ?? previous?.pubkey
      const prfSlot = patch.prfSlot ?? previous?.prfSlot
      const prfAaguid = patch.prfAaguid ?? previous?.prfAaguid
      const isMskRoot = patch.isMskRoot ?? previous?.isMskRoot
      const authenticatorType = patch.authenticatorType ?? previous?.authenticatorType
      doc.entries[credentialId] = {
        usertag: patch.usertag ?? previous?.usertag ?? "",
        l2Address: (patch.l2Address ?? previous?.l2Address ?? "").toLowerCase(),
        ...(pubkey ? { pubkey } : {}),
        ...(prfSlot ? { prfSlot } : {}),
        ...(prfAaguid ? { prfAaguid } : {}),
        ...(isMskRoot !== undefined ? { isMskRoot } : {}),
        ...(authenticatorType ? { authenticatorType } : {}),
        updatedAt: Date.now(),
      }
      await this.backend.storePasskeyIdentityMap(JSON.stringify(doc))
    })
    // Keep the queue alive even if this write rejects
    this.writeQueue = task.catch(() => {})
    return task
  }

  async lookup(credentialId: string): Promise<PasskeyIdentityEntry | null> {
    const doc = await this.read()
    return doc.entries[credentialId] ?? null
  }

  /** Reverse lookup: most recently updated entry bound to this L2 address. */
  async findByL2Address(
    l2Address: string,
  ): Promise<(PasskeyIdentityEntry & { credentialId: string }) | null> {
    const needle = l2Address.toLowerCase()
    const doc = await this.read()
    let best: (PasskeyIdentityEntry & { credentialId: string }) | null = null
    for (const [credentialId, entry] of Object.entries(doc.entries)) {
      if (entry.l2Address !== needle) continue
      if (!best || entry.updatedAt >= best.updatedAt) {
        best = { credentialId, ...entry }
      }
    }
    return best
  }

  /**
   * Migrated/re-derived account recovery: the same passkey now backs a NEW L2 address (a v4→v5
   * migration mints a fresh Aztec address), so the tag entry — keyed by credentialId — still points
   * at the OLD address and reverse lookups by the new address miss. Rebind the user's tagged entry
   * to `l2Address` (preserving its usertag) and return that usertag, so the tag stays constant and
   * resolves for the new account. Returns null when no tagged entry exists.
   *
   * ponytail: picks the newest entry that carries a usertag — one tagged passkey identity per device
   * (the map's own docs treat collisions as impractical). Key by the active credentialId if
   * multi-account tagging ever lands.
   */
  async rebindUsertagToAddress(l2Address: string): Promise<string | null> {
    const needle = l2Address.toLowerCase()
    const doc = await this.read()
    let best: {
      credentialId: string
      usertag: string
      l2Address: string
      updatedAt: number
    } | null = null
    for (const [credentialId, entry] of Object.entries(doc.entries)) {
      if (!entry.usertag) continue
      if (!best || entry.updatedAt >= best.updatedAt) {
        best = {
          credentialId,
          usertag: entry.usertag,
          l2Address: entry.l2Address,
          updatedAt: entry.updatedAt,
        }
      }
    }
    if (!best) return null
    if (best.l2Address !== needle) await this.upsert(best.credentialId, { l2Address })
    return best.usertag
  }

  async entries(): Promise<Record<string, PasskeyIdentityEntry>> {
    return (await this.read()).entries
  }

  /** Tolerant read: missing item, corrupt JSON, or wrong shape all yield an empty document. */
  private async read(): Promise<PasskeyIdentityMapDocument> {
    try {
      const raw = await this.backend.loadPasskeyIdentityMap()
      if (!raw) return structuredClone(EMPTY_DOCUMENT)
      const parsed = JSON.parse(raw) as PasskeyIdentityMapDocument
      if (parsed?.version !== 1 || typeof parsed.entries !== "object" || !parsed.entries) {
        return structuredClone(EMPTY_DOCUMENT)
      }
      return parsed
    } catch {
      return structuredClone(EMPTY_DOCUMENT)
    }
  }
}
