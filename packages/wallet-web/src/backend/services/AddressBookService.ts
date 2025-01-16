export interface AddressEntry {
  name: string
  address: string
  email?: string
}

export class AddressBookService {
  private static STORAGE_KEY = "addressBook"
  // Mapping where key is address and value is an array of AddressEntry
  private addressMap: Record<string, AddressEntry[]> = {}

  constructor() {
    this.loadFromStorage()
  }

  private loadFromStorage(): void {
    const stored = localStorage.getItem(AddressBookService.STORAGE_KEY)
    if (stored) {
      this.addressMap = JSON.parse(stored)
    } else {
      this.addressMap = {}
    }
  }

  private saveToStorage(): void {
    localStorage.setItem(AddressBookService.STORAGE_KEY, JSON.stringify(this.addressMap))
  }

  /**
   * Retrieves all entries for a specific address.
   * @param address The address to retrieve entries for.
   * @returns An array of AddressEntry for the given address.
   */
  public getEntries(address: string): AddressEntry[] {
    return this.addressMap[address] || []
  }

  /**
   * Adds a new address entry.
   * @param entry The AddressEntry to add.
   */
  public addEntry(address: string, entry: AddressEntry): void {
    if (!this.addressMap[address]) {
      this.addressMap[address] = []
    }
    this.addressMap[address].push(entry)
    this.saveToStorage()
  }

  public addEntries(address: string, entries: AddressEntry[]): void {
    if (!this.addressMap[address]) {
      this.addressMap[address] = []
    }
    this.addressMap[address].push(...entries)
    this.saveToStorage()
  }

  public modifyEntry(addressKey: string, entry: AddressEntry): void {
    const entries = this.addressMap[addressKey]
    if (entries) {
      this.addressMap[addressKey] = entries.map((e) => (e.address === entry.address ? entry : e))
      this.saveToStorage()
    }
  }

  /**
   * Removes a specific entry or all entries for a given address.
   * @param address The address of the entry to remove.
   * @param name (Optional) The name of the specific entry to remove.
   */
  public removeEntry(addressKey: string, addressToRemove: string): void {
    const entries = this.addressMap[addressKey]
    if (entries) {
      // Find the index of the specific entry to remove
      const indexToRemove = entries.findIndex((entry) => entry.address === addressToRemove)
      if (indexToRemove !== -1) {
        // Remove only that specific entry
        entries.splice(indexToRemove, 1)

        // If no entries left for this address key, remove the key
        if (entries.length === 0) {
          delete this.addressMap[addressKey]
        }

        this.saveToStorage()
      }
    }
  }

  public removeAllEntries(address: string): void {
    delete this.addressMap[address]
    this.saveToStorage()
  }
}
