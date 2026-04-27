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
    // Check if global address book already exists
    const globalStored = await this.storage.getItem(GLOBAL_ADDRESS_BOOK_STORAGE_KEY)

    if (globalStored) {
      // If global address book exists, use it
      this.networkEntriesMap = JSON.parse(globalStored)
    } else {
      // If not, check for legacy data and migrate if needed
      const legacyStored = await this.storage.getItem(ADDRESS_BOOK_STORAGE_KEY)

      if (legacyStored) {
        // Migrate from legacy format
        this.networkAddressMap = JSON.parse(legacyStored)
        await this.migrateFromLegacyFormat()
      } else {
        // Initialize with empty object
        this.networkEntriesMap = {}
      }
    }
  }

  private async migrateFromLegacyFormat(): Promise<void> {
    // Create the new structure
    this.networkEntriesMap = {}

    // For each network in the old structure
    Object.keys(this.networkAddressMap).forEach((network) => {
      const networkMap = this.networkAddressMap[network]!
      const allEntries: AddressEntry[] = []

      // For each wallet address in this network
      Object.keys(networkMap).forEach((walletAddress) => {
        const entries = networkMap[walletAddress]!

        // Add all entries, avoiding duplicates
        entries.forEach((entry) => {
          // Check if this entry is already in allEntries (checking by address)
          const isDuplicate = allEntries.some(
            (existing) =>
              existing.address === entry.address ||
              existing.email === entry.email ||
              existing.name.trim().replace(/\s+/g, "").toLowerCase() ===
                entry.name.trim().replace(/\s+/g, "").toLowerCase(),
          )

          if (!isDuplicate) {
            allEntries.push(entry)
          }
        })
      })

      // Store combined entries for this network
      this.networkEntriesMap[network] = allEntries
    })

    // Save the new structure
    await this.saveToStorage()

    // Clean up the old structure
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

    // Find the original entry to exclude from validation
    const originalEntry = networkEntries.find((e) => e.address === originalAddress)
    if (!originalEntry) {
      throw new Error("Original entry not found")
    }

    // If address is being changed, validate the new one excluding the original entry
    if (originalAddress !== entry.address) {
      await this.validateDuplicateEntryExcluding(entry, originalEntry)
    } else {
      // If address is not changing, only validate name and email excluding the original entry
      await this.validateDuplicateNameExcluding(entry.name, originalEntry)
      if (entry.email) {
        await this.validateDuplicateEmailExcluding(entry.email, originalEntry)
      }
    }

    // Find and update the entry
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

    // First, find the entry we want to update
    const entryIndex = networkEntries.findIndex((e) => e.address === originalAddress)
    if (entryIndex === -1) {
      // Entry not found - it might have been removed as a conflict
      // Check if there's already an entry with the target address and same email
      const existingWithTargetAddress = networkEntries.find(
        (e) => e.address === entry.address && e.email === entry.email,
      )

      if (existingWithTargetAddress) {
        // Entry already exists with correct address and email, just update it
        const targetIndex = networkEntries.findIndex(
          (e) => e.address === entry.address && e.email === entry.email,
        )
        if (targetIndex !== -1) {
          networkEntries[targetIndex] = entry
          await this.saveToStorage()
          return
        }
      }

      // If we can't find either the original or a target, add as new entry
      console.log(`Original entry with address ${originalAddress} not found, adding as new entry`)
      networkEntries.push(entry)
      await this.saveToStorage()
      return
    }

    // If address is being changed and there's a conflict, resolve it by treating registry as source of truth
    if (originalAddress !== entry.address) {
      // Check if another entry (not the one we're updating) has the new address
      const conflictingEntry = networkEntries.find(
        (e) => e.address === entry.address && e.address !== originalAddress,
      )

      if (conflictingEntry) {
        // Remove by filtering out the conflicting entry directly
        const updatedEntries = networkEntries.filter((e) => e.address !== conflictingEntry.address)
        this.networkEntriesMap[(await NetworkStorage.get().getNetwork()).name] = updatedEntries

        // Update our entry index since the array might have changed
        const newEntryIndex = updatedEntries.findIndex((e) => e.address === originalAddress)
        if (newEntryIndex !== -1) {
          updatedEntries[newEntryIndex] = entry
          await this.saveToStorage()
        } else {
          console.error(`Original entry lost after removing conflict`)
        }
      } else {
        // No conflict, just update the entry
        networkEntries[entryIndex] = entry
        await this.saveToStorage()
        console.log(
          `Successfully updated entry for ${entry.email} from ${originalAddress} to ${entry.address}`,
        )
      }
    } else {
      // Address not changing, just update other fields
      networkEntries[entryIndex] = entry
      await this.saveToStorage()
      console.log(`Successfully updated entry for ${entry.email} (address unchanged)`)
    }
  }

  private async validateDuplicateEntry(entry: AddressEntry): Promise<void> {
    const networkEntries = await this.getCurrentNetworkEntries()

    // Validate address
    if (networkEntries.some((e) => e.address === entry.address)) {
      throw new Error("Duplicate entry - address")
    }

    // Validate email if provided
    if (entry.email && networkEntries.some((e) => e.email === entry.email)) {
      throw new Error("Duplicate entry - email")
    }

    // Validate tag if provided
    if (entry.tag && networkEntries.some((e) => e.tag === entry.tag)) {
      throw new Error("Duplicate entry - tag")
    }

    // Validate name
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

  private async validateDuplicateEmail(email: string): Promise<void> {
    const networkEntries = await this.getCurrentNetworkEntries()

    if (networkEntries.some((e) => e.email === email)) {
      throw new Error("Duplicate entry - email")
    }
  }

  // Validation methods that exclude a specific entry (for modifications)
  private async validateDuplicateEntryExcluding(
    entry: AddressEntry,
    excludeEntry: AddressEntry,
  ): Promise<void> {
    const networkEntries = await this.getCurrentNetworkEntries()

    // Validate address, excluding the specified entry
    if (networkEntries.some((e) => e.address === entry.address && e !== excludeEntry)) {
      throw new Error("Duplicate entry - address")
    }

    // Validate email if provided, excluding the specified entry
    if (entry.email && networkEntries.some((e) => e.email === entry.email && e !== excludeEntry)) {
      throw new Error("Duplicate entry - email")
    }

    // Validate tag if provided, excluding the specified entry
    if (entry.tag && networkEntries.some((e) => e.tag === entry.tag && e !== excludeEntry)) {
      throw new Error("Duplicate entry - tag")
    }

    // Validate name, excluding the specified entry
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

  private async validateDuplicateEmailExcluding(
    email: string,
    excludeEntry: AddressEntry,
  ): Promise<void> {
    const networkEntries = await this.getCurrentNetworkEntries()

    if (networkEntries.some((e) => e.email === email && e !== excludeEntry)) {
      throw new Error("Duplicate entry - email")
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

  // Method to add an auto-generated entry for email recipients
  public async addAutoEntry(email: string, address: string): Promise<void> {
    console.log("AddressBookStorage.addAutoEntry called with:", { email, address })
    const networkEntries = await this.getCurrentNetworkEntries()
    console.log("Current network entries:", networkEntries.length)

    // Check if entry already exists by email or address
    const existingByEmail = networkEntries.find((e) => e.email === email)
    const existingByAddress = networkEntries.find((e) => e.address === address)

    console.log("Existing by email:", existingByEmail)
    console.log("Existing by address:", existingByAddress)

    if (existingByEmail || existingByAddress) {
      // If entry exists, just return without adding duplicate
      console.log("Entry already exists, skipping auto-add")
      return
    }

    const autoEntry: AddressEntry = {
      name: email.split("@")[0]!, // Use only the part before @ as the name
      address: address,
      email: email,
      verified: false, // Auto-added entries are not verified by default
      autoAdded: true, // Mark as auto-added
    }

    console.log("Adding auto entry:", autoEntry)
    networkEntries.push(autoEntry)
    await this.saveToStorage()
    console.log("Auto entry added successfully. New entries count:", networkEntries.length)
  }

  // Method to get only auto-added entries
  public async getAutoAddedEntries(): Promise<AddressEntry[]> {
    const entries = await this.getCurrentNetworkEntries()
    return entries.filter((entry) => entry.autoAdded === true)
  }

  // Method to get only manually added entries
  public async getManualEntries(): Promise<AddressEntry[]> {
    const entries = await this.getCurrentNetworkEntries()
    return entries.filter((entry) => entry.autoAdded !== true)
  }

  // Method to update verification status without duplicate validation
  public async updateVerificationStatus(address: string, verified: boolean): Promise<boolean> {
    const networkEntries = await this.getCurrentNetworkEntries()

    // Find the entry by address
    const entryIndex = networkEntries.findIndex((e) => e.address === address)
    if (entryIndex === -1) {
      console.log(`Entry with address ${address} not found for verification update`)
      return false
    }

    // Check if the verification status is actually changing
    const currentEntry = networkEntries[entryIndex]!
    if (currentEntry.verified === verified) {
      // No change needed
      return false
    }

    // Update only the verified field
    networkEntries[entryIndex] = {
      ...currentEntry,
      verified: verified,
    }

    await this.saveToStorage()
    console.log(`Successfully updated verification status for ${address}: verified=${verified}`)
    return true
  }

  public async clear(): Promise<void> {
    await this.storage.removeItem(GLOBAL_ADDRESS_BOOK_STORAGE_KEY)
    await this.storage.removeItem(ADDRESS_BOOK_STORAGE_KEY)
    this.networkEntriesMap = {}
  }
}
