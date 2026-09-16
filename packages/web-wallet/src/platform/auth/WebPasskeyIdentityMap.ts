import type { IStorageAdapter } from "@obsidion/front-core"
import type { RecoveryMetadata } from "@obsidion/sdk"
import {
  PASSKEY_IDENTITY_MAP_KEY as STORAGE_KEY,
  WEB_STORAGE_PREFIX,
} from "../storage/WebStorageAdapter"
import { withWebLock } from "../storage/webLock"
const MAP_VERSION = 1
const LOCK_NAME = "webwallet.passkey-identity-map"

/** Every mutation of the map runs under one lock, so two tabs cannot erase each other's writes. */
const withMapLock = <T>(fn: () => Promise<T>) => withWebLock(LOCK_NAME, fn)

/** `usertag` is the claimed tag in the exact form that hashes to the on-chain nameHash. */
type StoredEntry = RecoveryMetadata & { rpId: string; createdAt: number; usertag?: string }
type StoredMap = { version: number; entries: Record<string, StoredEntry> }

function readMap(): StoredMap | undefined {
  try {
    const raw = localStorage.getItem(WEB_STORAGE_PREFIX + STORAGE_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as StoredMap
    return parsed.entries ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * Sync probe for route gating: does this device hold an MSK-root passkey
 * breadcrumb for `rpId`? Reads localStorage directly (the adapter is async but
 * localStorage-backed) so the router can gate without a loading frame. A
 * breadcrumb only proves a passkey WAS created here — deletion at the
 * authenticator is invisible until an assertion fails.
 */
export function hasMskRootBreadcrumb(rpId: string): boolean {
  return Object.values(readMap()?.entries ?? {}).some((e) => e?.rpId === rpId && e.isMskRoot)
}

/** Sync probe: does this device hold a record with an address for `credentialId` under `rpId`? */
export function hasRecordFor(rpId: string, credentialId: string): boolean {
  const entry = readMap()?.entries[credentialId]
  return entry?.rpId === rpId && Boolean(entry.l2Address)
}

/**
 * The tag this credential claimed, so /enter can name a recovered claim without
 * asking for it. Only ever a HINT: the caller re-hashes it against the on-chain
 * nameHash, so a stale or absent one costs a manual confirm, never a wrong
 * identity. Absent on a browser that has never held this account (the tag lives
 * on-chain as a hash and nowhere else), which is why /enter keeps the prompt.
 */
export function usertagFor(rpId: string, credentialId: string): string | undefined {
  const entry = readMap()?.entries[credentialId]
  return entry?.rpId === rpId ? entry.usertag : undefined
}

export function rememberUsertag(
  rpId: string,
  credentialId: string,
  usertag: string,
): Promise<void> {
  return withMapLock(async () => {
    const map = readMap()
    const entry = map?.entries[credentialId]
    if (!map || entry?.rpId !== rpId || entry.usertag === usertag) return
    map.entries[credentialId] = { ...entry, usertag }
    try {
      localStorage.setItem(WEB_STORAGE_PREFIX + STORAGE_KEY, JSON.stringify(map))
    } catch {
      // A full localStorage only costs the hint.
    }
  })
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
      if (
        parsed.version !== MAP_VERSION ||
        !parsed.entries ||
        typeof parsed.entries !== "object" ||
        Array.isArray(parsed.entries)
      ) {
        return { version: MAP_VERSION, entries: {} }
      }
      return parsed
    } catch {
      return { version: MAP_VERSION, entries: {} }
    }
  }

  /** `stillOwns` is asked under the lock, before the write: a caller whose operation ended writes nothing. */
  async upsert(meta: RecoveryMetadata, stillOwns?: () => boolean): Promise<void> {
    await withMapLock(async () => {
      if (stillOwns && !stillOwns()) return
      const map = await this.load()
      if (stillOwns && !stillOwns()) return
      // Spread the existing entry first: re-recording a credential (every /enter) must not drop
      // the usertag hint written after the claim.
      const stored = map.entries[meta.credentialId]
      const previous = stored?.rpId === this.rpId ? stored : undefined
      // An inference is only ever written by `setInferredTransports`; a stored one survives here.
      // A creation list is written once: a stored one stays, whatever this write carries.
      const { inferredTransports: _, transports: incoming, ...record } = meta
      const transports = previous?.transports ?? incoming
      map.entries[meta.credentialId] = {
        ...previous,
        ...record,
        ...(transports ? { transports } : {}),
        rpId: this.rpId,
        createdAt: Date.now(),
      }
      await this.storage.setItem(STORAGE_KEY, JSON.stringify(map))
    })
  }

  /**
   * Set the transports this browser's assertions implied, on an entry that exists for this RP and
   * carries neither a creation list nor an inference yet; `undefined` removes the inference. Judged
   * under the lock, so a racing creation-list write wins and a queued clear lands before a later
   * set. Nothing else on the entry changes.
   */
  async setInferredTransports(
    credentialId: string,
    transports: readonly string[] | undefined,
  ): Promise<void> {
    await withMapLock(async () => {
      const map = await this.load()
      const entry = map.entries[credentialId]
      if (entry?.rpId !== this.rpId) return
      if (transports) {
        if (entry.transports || entry.inferredTransports) return
        map.entries[credentialId] = { ...entry, inferredTransports: transports }
      } else {
        if (!entry.inferredTransports) return
        const { inferredTransports: _, ...rest } = entry
        map.entries[credentialId] = rest
      }
      await this.storage.setItem(STORAGE_KEY, JSON.stringify(map))
    })
  }

  async get(credentialId: string): Promise<RecoveryMetadata | undefined> {
    const entry = (await this.load()).entries[credentialId]
    return entry?.rpId === this.rpId ? entry : undefined
  }

  /** Most recently created MSK-root credential for this RP. */
  async getMskRoot(): Promise<RecoveryMetadata | undefined> {
    const entries = Object.values((await this.load()).entries)
      .filter((entry) => entry?.rpId === this.rpId && entry.isMskRoot)
      .sort((a, b) => b.createdAt - a.createdAt)
    return entries[0]
  }

  async discardOtherRps(): Promise<void> {
    await withMapLock(async () => {
      const map = await this.load()
      const entries = Object.fromEntries(
        Object.entries(map.entries).filter(([, entry]) => entry?.rpId === this.rpId),
      )
      if (Object.keys(entries).length !== Object.keys(map.entries).length) {
        await this.storage.setItem(STORAGE_KEY, JSON.stringify({ ...map, entries }))
      }
    })
  }

  async clear(): Promise<void> {
    await withMapLock(() => this.storage.removeItem(STORAGE_KEY))
  }
}
