import type { IStorageAdapter } from "@obsidion/front-core"
import { strictAsyncStorageAdapter } from "../platform/adapters/StrictAsyncStorageAdapter"
import { DEFAULT_PERSISTED_USER_PROFILE, PersistedUserProfile } from "./types"

type Listener = (profile: PersistedUserProfile) => void

const KEY_PREFIX = "obsidion_user_profile_"
const storageKey = (l2Address: string) => `${KEY_PREFIX}${l2Address.toLowerCase()}`

/**
 * Per-account profile persistence. Keyed by `l2Address` only — all Profile
 * fields are identity- or user-scoped, never network-scoped. Writes go
 * through a strict adapter so a failing `setItem` reaches the caller (the
 * toggle UIs rely on this to revert on error).
 *
 * A process-level registry holds one instance per `l2Address`. Switching
 * accounts constructs (or reuses) a different instance — each instance is
 * bound to its own storage key and does not see other accounts' data.
 */
export class UserProfileStorage {
  private static registry = new Map<string, UserProfileStorage>()

  private current: PersistedUserProfile = { ...DEFAULT_PERSISTED_USER_PROFILE }
  private loaded = false
  private loadingPromise: Promise<void> | null = null
  private loadedListeners = new Set<Listener>()
  private changedListeners = new Set<Listener>()

  private constructor(
    public readonly l2Address: string,
    private storage: IStorageAdapter,
  ) {}

  static get(l2Address: string, storage: IStorageAdapter = strictAsyncStorageAdapter): UserProfileStorage {
    const normalized = l2Address.toLowerCase()
    const existing = UserProfileStorage.registry.get(normalized)
    if (existing) return existing
    const instance = new UserProfileStorage(normalized, storage)
    UserProfileStorage.registry.set(normalized, instance)
    return instance
  }

  /** Test-only helper. */
  static __clearRegistry(): void {
    UserProfileStorage.registry.clear()
  }

  /**
   * Loads the persisted profile (or defaults). Emits `'loaded'` to every
   * subscriber exactly once per load. Safe to call repeatedly — in-flight
   * loads dedupe.
   */
  async load(): Promise<PersistedUserProfile> {
    if (this.loaded) return this.current
    if (this.loadingPromise) {
      await this.loadingPromise
      return this.current
    }
    this.loadingPromise = this.performLoad()
    await this.loadingPromise
    return this.current
  }

  private async performLoad(): Promise<void> {
    const raw = await this.storage.getItem(storageKey(this.l2Address))
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<PersistedUserProfile>
        this.current = { ...DEFAULT_PERSISTED_USER_PROFILE, ...parsed }
      } catch {
        this.current = { ...DEFAULT_PERSISTED_USER_PROFILE }
      }
    } else {
      this.current = { ...DEFAULT_PERSISTED_USER_PROFILE }
    }
    this.loaded = true
    this.loadingPromise = null
    this.emitLoaded()
  }

  get(): PersistedUserProfile {
    return this.current
  }

  /** Partial merge + persist. Rejects on storage failure — callers revert UI. */
  async save(partial: Partial<PersistedUserProfile>): Promise<void> {
    const next = { ...this.current, ...partial }
    await this.storage.setItem(storageKey(this.l2Address), JSON.stringify(next))
    this.current = next
    this.emitChanged()
  }

  /** Clears in-memory state + storage. Called on account rotation. */
  async reset(): Promise<void> {
    this.current = { ...DEFAULT_PERSISTED_USER_PROFILE }
    await this.storage.removeItem(storageKey(this.l2Address))
    this.emitChanged()
  }

  onLoaded(listener: Listener): () => void {
    this.loadedListeners.add(listener)
    if (this.loaded) listener(this.current)
    return () => this.loadedListeners.delete(listener)
  }

  onChanged(listener: Listener): () => void {
    this.changedListeners.add(listener)
    return () => this.changedListeners.delete(listener)
  }

  private emitLoaded(): void {
    for (const l of this.loadedListeners) l(this.current)
  }

  private emitChanged(): void {
    for (const l of this.changedListeners) l(this.current)
  }
}
