import { AddressEntry } from "./types.js"
import { ADDRESS_BOOK_STORAGE_KEY } from "./constants.js"
import { IStorageAdapter } from "./adapter.js"

const ORPHAN_GLOBAL_KEY = "obsidion_global_addressbook"

export class AddressBookStorage {
  private static instance: AddressBookStorage | null = null
  private storage: IStorageAdapter
  private entries: AddressEntry[] = []
  private loadPromise: Promise<void> | null = null

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): AddressBookStorage {
    if (!AddressBookStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      AddressBookStorage.instance = new AddressBookStorage(storage)
    }
    return AddressBookStorage.instance
  }

  /**
   * Single-flight load. Subsequent callers share the in-flight promise.
   * Rejected loads clear the cached promise so a transient adapter failure
   * doesn't permanently lock the singleton — the next public call retries.
   */
  private ensureLoaded(): Promise<void> {
    if (this.loadPromise === null) {
      this.loadPromise = this.doLoad().catch((error) => {
        this.loadPromise = null
        throw error
      })
    }
    return this.loadPromise
  }

  /** Public initializer kept for caller compatibility (mobile calls this on mount). */
  public async initialize(): Promise<void> {
    await this.ensureLoaded()
  }

  private async doLoad(): Promise<void> {
    // Opportunistic delete of the legacy global key. The post-merge code wrote
    // real user data under this key; we don't migrate it (no backwards-compat
    // line per the brainstorm), but we wipe it so it doesn't linger on disk.
    await this.storage.removeItem(ORPHAN_GLOBAL_KEY)

    const raw = await this.storage.getItem(ADDRESS_BOOK_STORAGE_KEY)
    if (raw === null) {
      this.entries = []
      return
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      await this.storage.removeItem(ADDRESS_BOOK_STORAGE_KEY)
      this.entries = []
      return
    }

    if (!Array.isArray(parsed)) {
      // Old per-network or per-network+per-wallet shape. Wipe and treat as empty.
      await this.storage.removeItem(ADDRESS_BOOK_STORAGE_KEY)
      this.entries = []
      return
    }

    const cleaned: AddressEntry[] = []
    let droppedAny = false
    for (const candidate of parsed) {
      if (this.isValidEntry(candidate)) {
        cleaned.push(candidate)
      } else {
        droppedAny = true
      }
    }

    this.entries = cleaned
    if (droppedAny) {
      // Persist the cleaned array so the same dirty data isn't re-filtered next launch.
      await this.saveToStorage()
    }
  }

  private isValidEntry(value: unknown): value is AddressEntry {
    if (value === null || typeof value !== "object") return false
    const v = value as Record<string, unknown>
    if (typeof v.name !== "string" || typeof v.address !== "string") return false
    if (v.tag !== undefined && typeof v.tag !== "string") return false
    return true
  }

  private async saveToStorage(): Promise<void> {
    await this.storage.setItem(ADDRESS_BOOK_STORAGE_KEY, JSON.stringify(this.entries))
  }

  public async getEntries(): Promise<AddressEntry[]> {
    await this.ensureLoaded()
    return this.entries
  }

  public async findByTag(tag: string): Promise<AddressEntry | undefined> {
    await this.ensureLoaded()
    return this.entries.find((entry) => entry.tag === tag)
  }

  public async addEntry(entry: AddressEntry): Promise<void> {
    await this.ensureLoaded()
    this.validateDuplicateEntry(entry)
    this.entries.push(entry)
    await this.saveToStorage()
  }

  public async addEntries(entries: AddressEntry[]): Promise<void> {
    await this.ensureLoaded()
    for (const entry of entries) {
      this.validateDuplicateEntry(entry)
    }
    this.entries.push(...entries)
    await this.saveToStorage()
  }

  public async modifyEntry(entry: AddressEntry, originalAddress: string): Promise<void> {
    await this.ensureLoaded()

    const originalEntry = this.entries.find((e) => e.address === originalAddress)
    if (!originalEntry) {
      throw new Error("Original entry not found")
    }

    if (originalAddress !== entry.address) {
      this.validateDuplicateEntryExcluding(entry, originalEntry)
    } else {
      this.validateDuplicateNameExcluding(entry.name, originalEntry)
    }

    const index = this.entries.findIndex((e) => e.address === originalAddress)
    if (index !== -1) {
      this.entries[index] = entry
      await this.saveToStorage()
    }
  }

  public async modifyEntryFromRegistry(
    entry: AddressEntry,
    originalAddress: string,
  ): Promise<void> {
    await this.ensureLoaded()

    const entryIndex = this.entries.findIndex((e) => e.address === originalAddress)
    if (entryIndex === -1) {
      const targetIndex = this.entries.findIndex((e) => e.address === entry.address)
      if (targetIndex !== -1) {
        this.entries[targetIndex] = entry
        await this.saveToStorage()
        return
      }

      this.entries.push(entry)
      await this.saveToStorage()
      return
    }

    if (originalAddress !== entry.address) {
      const conflictingEntry = this.entries.find(
        (e) => e.address === entry.address && e.address !== originalAddress,
      )

      if (conflictingEntry) {
        this.entries = this.entries.filter((e) => e.address !== conflictingEntry.address)
        const newEntryIndex = this.entries.findIndex((e) => e.address === originalAddress)
        if (newEntryIndex !== -1) {
          this.entries[newEntryIndex] = entry
          await this.saveToStorage()
        } else {
          console.error(`Original entry lost after removing conflict`)
        }
      } else {
        this.entries[entryIndex] = entry
        await this.saveToStorage()
      }
    } else {
      this.entries[entryIndex] = entry
      await this.saveToStorage()
    }
  }

  private validateDuplicateEntry(entry: AddressEntry): void {
    if (this.entries.some((e) => e.address === entry.address)) {
      throw new Error("Duplicate entry - address")
    }
    if (entry.tag && this.entries.some((e) => e.tag === entry.tag)) {
      throw new Error("Duplicate entry - tag")
    }
    this.validateDuplicateName(entry.name)
  }

  private validateDuplicateName(name: string): void {
    const normalized = name.trim().replace(/\s+/g, "").toLowerCase()
    if (
      this.entries.some((e) => e.name.trim().replace(/\s+/g, "").toLowerCase() === normalized)
    ) {
      throw new Error("Duplicate entry - name")
    }
  }

  private validateDuplicateEntryExcluding(
    entry: AddressEntry,
    excludeEntry: AddressEntry,
  ): void {
    if (this.entries.some((e) => e.address === entry.address && e !== excludeEntry)) {
      throw new Error("Duplicate entry - address")
    }
    if (entry.tag && this.entries.some((e) => e.tag === entry.tag && e !== excludeEntry)) {
      throw new Error("Duplicate entry - tag")
    }
    this.validateDuplicateNameExcluding(entry.name, excludeEntry)
  }

  private validateDuplicateNameExcluding(name: string, excludeEntry: AddressEntry): void {
    const normalized = name.trim().replace(/\s+/g, "").toLowerCase()
    if (
      this.entries.some(
        (e) =>
          e.name.trim().replace(/\s+/g, "").toLowerCase() === normalized && e !== excludeEntry,
      )
    ) {
      throw new Error("Duplicate entry - name")
    }
  }

  public async removeEntry(address: string): Promise<void> {
    await this.ensureLoaded()
    this.entries = this.entries.filter((entry) => entry.address !== address)
    await this.saveToStorage()
  }

  public async removeAllEntries(): Promise<void> {
    await this.ensureLoaded()
    this.entries = []
    await this.saveToStorage()
  }

  public async clear(): Promise<void> {
    // Drain any in-flight load before tearing down state, otherwise a pending
    // doLoad could resume after the clear and re-persist stale data.
    await this.ensureLoaded()
    await this.storage.removeItem(ADDRESS_BOOK_STORAGE_KEY)
    await this.storage.removeItem(ORPHAN_GLOBAL_KEY)
    this.entries = []
    this.loadPromise = null
  }
}
