import { AddressEntry } from "src/types"
import { NetworkStorage } from "../storages"

export const ADDRESS_BOOK_STORAGE_KEY = "obsidion_addressbook"
export const GLOBAL_ADDRESS_BOOK_STORAGE_KEY = "obsidion_global_addressbook"

export class AddressBookService {
  // New data structure: network as key, array of AddressEntry as value
  private networkEntriesMap: Record<string, AddressEntry[]> = {}
  // Keep old structure for migration
  private networkAddressMap: Record<string, Record<string, AddressEntry[]>> = {}

  constructor() {
    this.loadFromStorage()
  }

  private loadFromStorage(): void {
    // Check if global address book already exists
    const globalStored = localStorage.getItem(GLOBAL_ADDRESS_BOOK_STORAGE_KEY)

    if (globalStored) {
      // If global address book exists, use it
      this.networkEntriesMap = JSON.parse(globalStored)
    } else {
      // If not, check for legacy data and migrate if needed
      const legacyStored = localStorage.getItem(ADDRESS_BOOK_STORAGE_KEY)

      if (legacyStored) {
        // Migrate from legacy format
        this.networkAddressMap = JSON.parse(legacyStored)
        this.migrateFromLegacyFormat()
      } else {
        // Initialize with empty object
        this.networkEntriesMap = {}
      }
    }
  }

  private migrateFromLegacyFormat(): void {
    // Create the new structure
    this.networkEntriesMap = {}

    // For each network in the old structure
    Object.keys(this.networkAddressMap).forEach((network) => {
      const networkMap = this.networkAddressMap[network]
      const allEntries: AddressEntry[] = []

      // For each wallet address in this network
      Object.keys(networkMap).forEach((walletAddress) => {
        const entries = networkMap[walletAddress]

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
    this.saveToStorage()

    // Clean up the old structure
    this.networkAddressMap = {}
    localStorage.removeItem(ADDRESS_BOOK_STORAGE_KEY)
  }

  private saveToStorage(): void {
    localStorage.setItem(GLOBAL_ADDRESS_BOOK_STORAGE_KEY, JSON.stringify(this.networkEntriesMap))
  }

  private getCurrentNetworkEntries(): AddressEntry[] {
    const network = NetworkStorage.getNetworkSync().name
    if (!this.networkEntriesMap[network]) {
      this.networkEntriesMap[network] = []
    }
    return this.networkEntriesMap[network]
  }

  public getEntries(): AddressEntry[] {
    return this.getCurrentNetworkEntries()
  }

  public addEntry(entry: AddressEntry): void {
    const networkEntries = this.getCurrentNetworkEntries()
    this.validateDuplicateEntry(entry)
    networkEntries.push(entry)
    this.saveToStorage()
  }

  public addEntries(entries: AddressEntry[]): void {
    const networkEntries = this.getCurrentNetworkEntries()

    entries.forEach((entry) => {
      this.validateDuplicateEntry(entry)
    })

    networkEntries.push(...entries)
    this.saveToStorage()
  }

  public modifyEntry(entry: AddressEntry, originalAddress: string): void {
    const networkEntries = this.getCurrentNetworkEntries()

    // Find the original entry to exclude from validation
    const originalEntry = networkEntries.find((e) => e.address === originalAddress)
    if (!originalEntry) {
      throw new Error("Original entry not found")
    }

    // If address is being changed, validate the new one excluding the original entry
    if (originalAddress !== entry.address) {
      this.validateDuplicateEntryExcluding(entry, originalEntry)
    } else {
      // If address is not changing, only validate name and email excluding the original entry
      this.validateDuplicateNameExcluding(entry.name, originalEntry)
      if (entry.email) {
        this.validateDuplicateEmailExcluding(entry.email, originalEntry)
      }
    }

    // Find and update the entry
    const index = networkEntries.findIndex((e) => e.address === originalAddress)
    if (index !== -1) {
      networkEntries[index] = entry
      this.saveToStorage()
    }
  }

  public modifyEntryFromRegistry(entry: AddressEntry, originalAddress: string): void {
    const networkEntries = this.getCurrentNetworkEntries()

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
          this.saveToStorage()
          return
        }
      }

      // If we can't find either the original or a target, add as new entry
      console.log(`Original entry with address ${originalAddress} not found, adding as new entry`)
      networkEntries.push(entry)
      this.saveToStorage()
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
        this.networkEntriesMap[NetworkStorage.getNetworkSync().name] = updatedEntries

        // Update our entry index since the array might have changed
        const newEntryIndex = updatedEntries.findIndex((e) => e.address === originalAddress)
        if (newEntryIndex !== -1) {
          updatedEntries[newEntryIndex] = entry
          this.saveToStorage()
        } else {
          console.error(`Original entry lost after removing conflict`)
        }
      } else {
        // No conflict, just update the entry
        networkEntries[entryIndex] = entry
        this.saveToStorage()
        console.log(
          `Successfully updated entry for ${entry.email} from ${originalAddress} to ${entry.address}`,
        )
      }
    } else {
      // Address not changing, just update other fields
      networkEntries[entryIndex] = entry
      this.saveToStorage()
      console.log(`Successfully updated entry for ${entry.email} (address unchanged)`)
    }
  }

  private validateDuplicateEntry(entry: AddressEntry) {
    const networkEntries = this.getCurrentNetworkEntries()

    // Validate address
    if (networkEntries.some((e) => e.address === entry.address)) {
      throw new Error("Duplicate entry - address")
    }

    // Validate email if provided
    if (entry.email && networkEntries.some((e) => e.email === entry.email)) {
      throw new Error("Duplicate entry - email")
    }

    // Validate name
    this.validateDuplicateName(entry.name)
  }

  private validateDuplicateName(name: string) {
    const networkEntries = this.getCurrentNetworkEntries()
    const normalizedName = name.trim().replace(/\s+/g, "").toLowerCase()

    if (
      networkEntries.some((e) => e.name.trim().replace(/\s+/g, "").toLowerCase() === normalizedName)
    ) {
      throw new Error("Duplicate entry - name")
    }
  }

  private validateDuplicateEmail(email: string) {
    const networkEntries = this.getCurrentNetworkEntries()

    if (networkEntries.some((e) => e.email === email)) {
      throw new Error("Duplicate entry - email")
    }
  }

  // Validation methods that exclude a specific entry (for modifications)
  private validateDuplicateEntryExcluding(entry: AddressEntry, excludeEntry: AddressEntry) {
    const networkEntries = this.getCurrentNetworkEntries()

    // Validate address, excluding the specified entry
    if (networkEntries.some((e) => e.address === entry.address && e !== excludeEntry)) {
      throw new Error("Duplicate entry - address")
    }

    // Validate email if provided, excluding the specified entry
    if (entry.email && networkEntries.some((e) => e.email === entry.email && e !== excludeEntry)) {
      throw new Error("Duplicate entry - email")
    }

    // Validate name, excluding the specified entry
    this.validateDuplicateNameExcluding(entry.name, excludeEntry)
  }

  private validateDuplicateNameExcluding(name: string, excludeEntry: AddressEntry) {
    const networkEntries = this.getCurrentNetworkEntries()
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

  private validateDuplicateEmailExcluding(email: string, excludeEntry: AddressEntry) {
    const networkEntries = this.getCurrentNetworkEntries()

    if (networkEntries.some((e) => e.email === email && e !== excludeEntry)) {
      throw new Error("Duplicate entry - email")
    }
  }

  public removeEntry(address: string): void {
    const networkEntries = this.getCurrentNetworkEntries()
    this.networkEntriesMap[NetworkStorage.getNetworkSync().name] = networkEntries.filter(
      (entry) => entry.address !== address,
    )
    this.saveToStorage()
  }

  public removeAllEntries(): void {
    this.networkEntriesMap[NetworkStorage.getNetworkSync().name] = []
    this.saveToStorage()
  }

  // Method to add an auto-generated entry for email recipients
  public addAutoEntry(email: string, address: string): void {
    console.log("AddressBookService.addAutoEntry called with:", { email, address })
    const networkEntries = this.getCurrentNetworkEntries()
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
      name: email.split("@")[0], // Use only the part before @ as the name
      address: address,
      email: email,
      verified: false, // Auto-added entries are not verified by default
      autoAdded: true, // Mark as auto-added
    }

    console.log("Adding auto entry:", autoEntry)
    networkEntries.push(autoEntry)
    this.saveToStorage()
    console.log("Auto entry added successfully. New entries count:", networkEntries.length)
  }

  // Method to get only auto-added entries
  public getAutoAddedEntries(): AddressEntry[] {
    return this.getCurrentNetworkEntries().filter((entry) => entry.autoAdded === true)
  }

  // Method to get only manually added entries
  public getManualEntries(): AddressEntry[] {
    return this.getCurrentNetworkEntries().filter((entry) => entry.autoAdded !== true)
  }

  // Method to update verification status without duplicate validation
  public updateVerificationStatus(address: string, verified: boolean): boolean {
    const networkEntries = this.getCurrentNetworkEntries()

    // Find the entry by address
    const entryIndex = networkEntries.findIndex((e) => e.address === address)
    if (entryIndex === -1) {
      console.log(`Entry with address ${address} not found for verification update`)
      return false
    }

    // Check if the verification status is actually changing
    const currentEntry = networkEntries[entryIndex]
    if (currentEntry.verified === verified) {
      // No change needed
      return false
    }

    // Update only the verified field
    networkEntries[entryIndex] = {
      ...currentEntry,
      verified: verified,
    }

    this.saveToStorage()
    console.log(`Successfully updated verification status for ${address}: verified=${verified}`)
    return true
  }
}
