import { DISMISSED_PAYLINKS_STORAGE_KEY } from "./storage-constants.js"
import type { IStorageAdapter } from "./adapter.js"

/**
 * PaylinkDismissalStore — the set of payment-link hashes the user has actively
 * **Declined** in the claim sheet.
 *
 * When a paylink deeplink (`zkmoney://claim/<hash>#<key>` or
 * `https://claim.zk.money/<hash>#<key>`) is opened, the deeplink handler
 * consults this store before auto-presenting the Accept/Decline sheet — a link
 * the user has already declined must not nag them on every subsequent open.
 *
 * The dedupe key is the paylink's truncated commitment **hash** (the last path
 * segment of the URL, before the `#key` fragment) — stable across opens of the
 * same link and computable without decrypting the payload, so the handler can
 * gate on it cheaply. Declining is a local-only intent (the escrow stays on
 * chain until the sender reclaims it after the grace period); nothing about a
 * declined link is sent anywhere.
 *
 * Manual paste deliberately ignores this set: if the user explicitly pastes a
 * link they previously declined, they clearly want to reconsider it.
 */
export class PaylinkDismissalStore {
  private static instance: PaylinkDismissalStore | null = null
  private storage: IStorageAdapter
  private hashes: Set<string> = new Set()
  private loadPromise: Promise<void> | null = null

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): PaylinkDismissalStore {
    if (!PaylinkDismissalStore.instance) {
      if (!storage) {
        throw new Error("First call to get requires a storage adapter")
      }
      PaylinkDismissalStore.instance = new PaylinkDismissalStore(storage)
    }
    return PaylinkDismissalStore.instance
  }

  /** Test seam — drops the singleton. Production code never calls this. */
  static resetForTests(): void {
    PaylinkDismissalStore.instance = null
  }

  public async initialize(): Promise<void> {
    await this.ensureLoaded()
  }

  private ensureLoaded(): Promise<void> {
    if (this.loadPromise === null) {
      this.loadPromise = this.doLoad().catch((error) => {
        this.loadPromise = null
        throw error
      })
    }
    return this.loadPromise
  }

  private async doLoad(): Promise<void> {
    const raw = await this.storage.getItem(DISMISSED_PAYLINKS_STORAGE_KEY)
    if (raw === null) {
      this.hashes = new Set()
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      await this.storage.removeItem(DISMISSED_PAYLINKS_STORAGE_KEY)
      this.hashes = new Set()
      return
    }
    if (!Array.isArray(parsed)) {
      await this.storage.removeItem(DISMISSED_PAYLINKS_STORAGE_KEY)
      this.hashes = new Set()
      return
    }
    this.hashes = new Set(parsed.filter((h): h is string => typeof h === "string"))
  }

  private async saveToStorage(): Promise<void> {
    await this.storage.setItem(
      DISMISSED_PAYLINKS_STORAGE_KEY,
      JSON.stringify([...this.hashes]),
    )
  }

  /** True if this paylink hash has been declined. */
  public async has(hash: string): Promise<boolean> {
    await this.ensureLoaded()
    return this.hashes.has(hash)
  }

  /** Record a declined paylink hash. Idempotent. */
  public async add(hash: string): Promise<void> {
    await this.ensureLoaded()
    if (!this.hashes.has(hash)) {
      this.hashes.add(hash)
      await this.saveToStorage()
    }
  }
}
