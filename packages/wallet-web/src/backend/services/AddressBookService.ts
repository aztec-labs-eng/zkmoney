import { AddressEntry } from "src/types"
import { NetworkStorage } from "./storages"

export const ADDRESS_BOOK_STORAGE_KEY = "obsidion_addressbook"

export class AddressBookService {
  // Mapping where network is the first key, address is second key, and value is an array of AddressEntry
  private networkAddressMap: Record<string, Record<string, AddressEntry[]>> = {}

  constructor() {
    this.loadFromStorage()
  }

  private loadFromStorage(): void {
    const stored = localStorage.getItem(ADDRESS_BOOK_STORAGE_KEY)
    if (stored) {
      this.networkAddressMap = JSON.parse(stored)
    } else {
      this.networkAddressMap = {}
    }
  }

  private saveToStorage(): void {
    localStorage.setItem(ADDRESS_BOOK_STORAGE_KEY, JSON.stringify(this.networkAddressMap))
  }

  private getCurrentNetworkMap(): Record<string, AddressEntry[]> {
    const network = NetworkStorage.getNetworkSync().name
    if (!this.networkAddressMap[network]) {
      this.networkAddressMap[network] = {}
    }
    return this.networkAddressMap[network]
  }

  public getEntries(address: string): AddressEntry[] {
    const networkMap = this.getCurrentNetworkMap()
    return networkMap[address] || []
  }

  public addEntry(address: string, entry: AddressEntry): void {
    const networkMap = this.getCurrentNetworkMap()
    this.validateDuplicateEntry(address, entry)
    if (!networkMap[address]) {
      networkMap[address] = []
    }
    networkMap[address].push(entry)
    this.saveToStorage()
  }

  public addEntries(address: string, entries: AddressEntry[]): void {
    const networkMap = this.getCurrentNetworkMap()
    if (!networkMap[address]) {
      networkMap[address] = []
    }

    entries.forEach((entry) => {
      this.validateDuplicateEntry(address, entry)
    })

    networkMap[address].push(...entries)
    this.saveToStorage()
  }

  public modifyEntry(addressKey: string, entry: AddressEntry): void {
    const networkMap = this.getCurrentNetworkMap()
    const entries = networkMap[addressKey]

    this.validateDuplicateEntry(addressKey, entry)
    if (entries) {
      networkMap[addressKey] = entries.map((e) => (e.address === entry.address ? entry : e))
      this.saveToStorage()
    }
  }

  private validateDuplicateEntry(addressKey: string, entry: AddressEntry) {
    const networkMap = this.getCurrentNetworkMap()
    const entries = networkMap[addressKey] || []
    for (const e of entries) {
      if (e.address === entry.address) {
        throw new Error("Duplicate entry - address")
      }
      if (e.email === entry.email) {
        throw new Error("Duplicate entry - email")
      }
      if (
        e.name.trim().replace(/\s+/g, "").toLowerCase() ===
        entry.name.trim().replace(/\s+/g, "").toLowerCase()
      ) {
        throw new Error("Duplicate entry - name")
      }
    }
  }

  public removeEntry(addressKey: string, address: string): void {
    const networkMap = this.getCurrentNetworkMap()
    const entries = networkMap[addressKey]
    if (entries) {
      networkMap[addressKey] = entries.filter((entry) => entry.address !== address)
      if (networkMap[addressKey].length === 0) {
        delete networkMap[addressKey]
      }
    }
    this.saveToStorage()
  }

  public removeAllEntries(address: string): void {
    const networkMap = this.getCurrentNetworkMap()
    delete networkMap[address]
    this.saveToStorage()
  }
}
