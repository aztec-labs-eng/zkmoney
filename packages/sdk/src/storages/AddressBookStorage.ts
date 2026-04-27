import { AddressEntry } from "./types.js"
import { NetworkStorage } from "./NetworkStorage.js"
import { ADDRESS_BOOK_STORAGE_KEY, GLOBAL_ADDRESS_BOOK_STORAGE_KEY } from "./constants.js"
import { IStorageAdapter } from "./adapter.js"

export class AddressBookStorage {
  private static instance: AddressBookStorage | null = null
  private storage: IStorageAdapter
  private networkEntriesMap: Record<string, AddressEntry[]> = {}
  private networkAddressMap: Record<string, Record<string, AddressEntry[]>> = {}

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

  public async initialize(): Promise<void> {
    await this.loadFromStorage()
  }

  private async loadFromStorage(): Promise<void> {
    const globalStored = await this.storage.getItem(GLOBAL_ADDRESS_BOOK_STORAGE_KEY)

    if (globalStored) {
      this.networkEntriesMap = JSON.parse(globalStored)
    } else {
      const legacyStored = await this.storage.getItem(ADDRESS_BOOK_STORAGE_KEY)

      if (legacyStored) {
        this.networkAddressMap = JSON.parse(legacyStored)
        await this.migrateFromLegacyFormat()
      } else {
        this.networkEntriesMap = {}
      }
    }
  }

  private async migrateFromLegacyFormat(): Promise<void> {
    this.networkEntriesMap = {}

    Object.keys(this.networkAddressMap).forEach((network) => {
      const networkMap = this.networkAddressMap[network]!
      const allEntries: AddressEntry[] = []

      Object.keys(networkMap).forEach((walletAddress) => {
        const entries = networkMap[walletAddress]!

        entries.forEach((entry) => {
          const isDuplicate = allEntries.some(
            (existing) =>
              existing.address === entry.address ||
              existing.name.trim().replace(/\s+/g, "").toLowerCase() ===
                entry.name.trim().replace(/\s+/g, "").toLowerCase(),
          )

          if (!isDuplicate) {
            allEntries.push(entry)
          }
        })
      })

      this.networkEntriesMap[network] = allEntries
    })

    await this.saveToStorage()

    this.networkAddressMap = {}
    await this.storage.removeItem(ADDRESS_BOOK_STORAGE_KEY)
  }

  private async saveToStorage(): Promise<void> {
    await this.storage.setItem(
      GLOBAL_ADDRESS_BOOK_STORAGE_KEY,
      JSON.stringify(this.networkEntriesMap),
    )
  }

  private async getCurrentNetworkEntries(): Promise<AddressEntry[]> {
    const network = (await NetworkStorage.get().getNetwork()).name
    if (!this.networkEntriesMap[network]) {
      this.networkEntriesMap[network] = []
    }
    return this.networkEntriesMap[network]
  }

  public async getEntries(): Promise<AddressEntry[]> {
    return await this.getCurrentNetworkEntries()
  }

  public async findByTag(tag: string): Promise<AddressEntry | undefined> {
    const entries = await this.getCurrentNetworkEntries()
    return entries.find((entry) => entry.tag === tag)
  }

  public async addEntry(entry: AddressEntry): Promise<void> {
    const networkEntries = await this.getCurrentNetworkEntries()
    await this.validateDuplicateEntry(entry)
    networkEntries.push(entry)
    await this.saveToStorage()
  }

  public async addEntries(entries: AddressEntry[]): Promise<void> {
    const networkEntries = await this.getCurrentNetworkEntries()

    for (const entry of entries) {
      await this.validateDuplicateEntry(entry)
    }

    networkEntries.push(...entries)
    await this.saveToStorage()
  }

  public async modifyEntry(entry: AddressEntry, originalAddress: string): Promise<void> {
    const networkEntries = await this.getCurrentNetworkEntries()

    const originalEntry = networkEntries.find((e) => e.address === originalAddress)
    if (!originalEntry) {
      throw new Error("Original entry not found")
    }

    if (originalAddress !== entry.address) {
      await this.validateDuplicateEntryExcluding(entry, originalEntry)
    } else {
      await this.validateDuplicateNameExcluding(entry.name, originalEntry)
    }

    const index = networkEntries.findIndex((e) => e.address === originalAddress)
    if (index !== -1) {
      networkEntries[index] = entry
      await this.saveToStorage()
    }
  }

  public async modifyEntryFromRegistry(
    entry: AddressEntry,
    originalAddress: string,
  ): Promise<void> {
    const networkEntries = await this.getCurrentNetworkEntries()

    const entryIndex = networkEntries.findIndex((e) => e.address === originalAddress)
    if (entryIndex === -1) {
      const targetIndex = networkEntries.findIndex((e) => e.address === entry.address)
      if (targetIndex !== -1) {
        networkEntries[targetIndex] = entry
        await this.saveToStorage()
        return
      }

      console.log(`Original entry with address ${originalAddress} not found, adding as new entry`)
      networkEntries.push(entry)
      await this.saveToStorage()
      return
    }

    if (originalAddress !== entry.address) {
      const conflictingEntry = networkEntries.find(
        (e) => e.address === entry.address && e.address !== originalAddress,
      )

      if (conflictingEntry) {
        const updatedEntries = networkEntries.filter((e) => e.address !== conflictingEntry.address)
        this.networkEntriesMap[(await NetworkStorage.get().getNetwork()).name] = updatedEntries

        const newEntryIndex = updatedEntries.findIndex((e) => e.address === originalAddress)
        if (newEntryIndex !== -1) {
          updatedEntries[newEntryIndex] = entry
          await this.saveToStorage()
        } else {
          console.error(`Original entry lost after removing conflict`)
        }
      } else {
        networkEntries[entryIndex] = entry
        await this.saveToStorage()
        console.log(
          `Successfully updated entry for ${entry.address} from ${originalAddress} to ${entry.address}`,
        )
      }
    } else {
      networkEntries[entryIndex] = entry
      await this.saveToStorage()
      console.log(`Successfully updated entry for ${entry.address} (address unchanged)`)
    }
  }

  private async validateDuplicateEntry(entry: AddressEntry): Promise<void> {
    const networkEntries = await this.getCurrentNetworkEntries()

    if (networkEntries.some((e) => e.address === entry.address)) {
      throw new Error("Duplicate entry - address")
    }

    if (entry.tag && networkEntries.some((e) => e.tag === entry.tag)) {
      throw new Error("Duplicate entry - tag")
    }

    await this.validateDuplicateName(entry.name)
  }

  private async validateDuplicateName(name: string): Promise<void> {
    const networkEntries = await this.getCurrentNetworkEntries()
    const normalizedName = name.trim().replace(/\s+/g, "").toLowerCase()

    if (
      networkEntries.some((e) => e.name.trim().replace(/\s+/g, "").toLowerCase() === normalizedName)
    ) {
      throw new Error("Duplicate entry - name")
    }
  }

  private async validateDuplicateEntryExcluding(
    entry: AddressEntry,
    excludeEntry: AddressEntry,
  ): Promise<void> {
    const networkEntries = await this.getCurrentNetworkEntries()

    if (networkEntries.some((e) => e.address === entry.address && e !== excludeEntry)) {
      throw new Error("Duplicate entry - address")
    }

    if (entry.tag && networkEntries.some((e) => e.tag === entry.tag && e !== excludeEntry)) {
      throw new Error("Duplicate entry - tag")
    }

    await this.validateDuplicateNameExcluding(entry.name, excludeEntry)
  }

  private async validateDuplicateNameExcluding(
    name: string,
    excludeEntry: AddressEntry,
  ): Promise<void> {
    const networkEntries = await this.getCurrentNetworkEntries()
    const normalizedName = name.trim().replace(/\s+/g, "").toLowerCase()

    if (
      networkEntries.some(
        (e) =>
          e.name.trim().replace(/\s+/g, "").toLowerCase() === normalizedName && e !== excludeEntry,
      )
    ) {
      throw new Error("Duplicate entry - name")
    }
  }

  public async removeEntry(address: string): Promise<void> {
    const networkEntries = await this.getCurrentNetworkEntries()
    this.networkEntriesMap[(await NetworkStorage.get().getNetwork()).name] = networkEntries.filter(
      (entry) => entry.address !== address,
    )
    await this.saveToStorage()
  }

  public async removeAllEntries(): Promise<void> {
    this.networkEntriesMap[(await NetworkStorage.get().getNetwork()).name] = []
    await this.saveToStorage()
  }

  public async clear(): Promise<void> {
    await this.storage.removeItem(GLOBAL_ADDRESS_BOOK_STORAGE_KEY)
    await this.storage.removeItem(ADDRESS_BOOK_STORAGE_KEY)
    this.networkEntriesMap = {}
  }
}
