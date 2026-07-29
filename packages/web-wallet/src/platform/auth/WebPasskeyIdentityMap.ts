import type { IStorageAdapter } from "@obsidion/front-core"
import type { RecoveryMetadata } from "@obsidion/sdk"
import { WEB_STORAGE_PREFIX } from "../storage/WebStorageAdapter"

const STORAGE_KEY = "obsidion_web_passkey_identity_map"
const MAP_VERSION = 1

type StoredEntry = RecoveryMetadata & { rpId: string; createdAt: number }
type StoredMap = { version: number; entries: Record<string, StoredEntry> }

/**
 * Sync probe for route gating: does this device hold an MSK-root passkey
 * breadcrumb for `rpId`? Reads localStorage directly (the adapter is async but
 * localStorage-backed) so the router can gate without a loading frame. A
 * breadcrumb only proves a passkey WAS created here — deletion at the
 * authenticator is invisible until an assertion fails.
 */
export function hasMskRootBreadcrumb(rpId: string): boolean {
  try {
    const raw = localStorage.getItem(WEB_STORAGE_PREFIX + STORAGE_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw) as StoredMap
    return Object.values(parsed.entries ?? {}).some((e) => e.rpId === rpId && e.isMskRoot)
  } catch {
    return false
  }
}

/**
 * Recovery-breadcrumb store (`credentialId → RecoveryMetadata`), the web
 * counterpart of mobile's iCloud-synced `PasskeyIdentityMapStore`. Browser
 * storage is device-local, so a fresh browser legitimately has no record —
 * callers must handle map-less recovery (pubkey recovery + verify-before-
 * commit) rather than treat absence as an error. Entries are tagged with the
 * RP they were registered under and ignored when read under a different RP.
 */
export class WebPasskeyIdentityMap {
  constructor(private readonly storage: IStorageAdapter, private readonly rpId: string) {}

  private async load(): Promise<StoredMap> {
    try {
      const raw = await this.storage.getItem(STORAGE_KEY)
      if (!raw) return { version: MAP_VERSION, entries: {} }
      const parsed = JSON.parse(raw) as StoredMap
      if (parsed.version !== MAP_VERSION || typeof parsed.entries !== "object") {
        return { version: MAP_VERSION, entries: {} }
      }
      return parsed
    } catch {
      return { version: MAP_VERSION, entries: {} }
    }
  }

  async upsert(meta: RecoveryMetadata): Promise<void> {
    const map = await this.load()
    map.entries[meta.credentialId] = { ...meta, rpId: this.rpId, createdAt: Date.now() }
    await this.storage.setItem(STORAGE_KEY, JSON.stringify(map))
  }

  async get(credentialId: string): Promise<RecoveryMetadata | undefined> {
    const entry = (await this.load()).entries[credentialId]
    return entry?.rpId === this.rpId ? entry : undefined
  }

  /** Most recently created MSK-root credential for this RP. */
  async getMskRoot(): Promise<RecoveryMetadata | undefined> {
    const entries = Object.values((await this.load()).entries)
      .filter((entry) => entry.rpId === this.rpId && entry.isMskRoot)
      .sort((a, b) => b.createdAt - a.createdAt)
    return entries[0]
  }

  async clear(): Promise<void> {
    await this.storage.removeItem(STORAGE_KEY)
  }
}
