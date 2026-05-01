import type {
  AddressEntry,
  AddressEntryAvatar,
  AddressEntryL1Wallet,
  L1WalletContactProvenance,
} from "../../types"
import {
  ADDRESS_BOOK_STORAGE_KEY,
  GLOBAL_ADDRESS_BOOK_STORAGE_KEY,
} from "./constants"
import { NetworkStorage } from "./NetworkStorage"
import type { IStorageAdapter } from "./adapter"

export interface UpsertL1WalletContactInput {
  name: string
  address: string
  provider: string
  walletId?: string
  walletName?: string
  imageUrl?: string
  provenance: L1WalletContactProvenance
  avatar?: AddressEntryAvatar
  lastUsedAt?: number
}

const normalizeName = (name: string): string => name.trim().replace(/\s+/g, "").toLowerCase()
const normalizeAddress = (address: string): string => address.toLowerCase()
const addressKindOf = (entry: AddressEntry): "aztec-l2" | "ethereum-l1" =>
  entry.addressKind ?? "aztec-l2"

const sameL1WalletIdentity = (a: AddressEntry, b: AddressEntry): boolean => {
  if (addressKindOf(a) !== "ethereum-l1" || addressKindOf(b) !== "ethereum-l1") return false
  if (!a.l1Wallet?.provider || !b.l1Wallet?.provider) return false
  return (
    a.l1Wallet.provider === b.l1Wallet.provider &&
    normalizeAddress(a.address) === normalizeAddress(b.address)
  )
}

const sameAddressIdentity = (a: AddressEntry, b: AddressEntry): boolean => {
  const kindA = addressKindOf(a)
  const kindB = addressKindOf(b)
  if (kindA !== kindB) return false
  if (kindA === "ethereum-l1") return sameL1WalletIdentity(a, b)
  return normalizeAddress(a.address) === normalizeAddress(b.address)
}

const strongerProvenance = (
  current: L1WalletContactProvenance | undefined,
  incoming: L1WalletContactProvenance,
): L1WalletContactProvenance => {
  if (current === "deposit-attested" || incoming === "deposit-attested") return "deposit-attested"
  return incoming
}

export class AddressBookStorage {
  private static instance: AddressBookStorage | null = null
  private storage: IStorageAdapter
  private networkEntriesMap: Record<string, AddressEntry[]> = {}
  private networkAddressMap: Record<string, Record<string, AddressEntry[]>> = {}
  private loadPromise: Promise<void> | null = null

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): AddressBookStorage {
    if (!AddressBookStorage.instance) {
      if (!storage) {
        throw new Error("First call to AddressBookStorage.get() requires a storage adapter")
      }
      AddressBookStorage.instance = new AddressBookStorage(storage)
    }
    return AddressBookStorage.instance
  }

  static resetForTests(): void {
    AddressBookStorage.instance = null
  }

  public async initialize(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = this.loadFromStorage()
    }
    await this.loadPromise
  }

  private async loadFromStorage(): Promise<void> {
    const globalStored = await this.storage.getItem(GLOBAL_ADDRESS_BOOK_STORAGE_KEY)
    if (globalStored) {
      this.networkEntriesMap = JSON.parse(globalStored)
      return
    }

    const legacyStored = await this.storage.getItem(ADDRESS_BOOK_STORAGE_KEY)
    if (legacyStored) {
      this.networkAddressMap = JSON.parse(legacyStored)
      await this.migrateFromLegacyFormat()
      return
    }

    this.networkEntriesMap = {}
  }

  private async migrateFromLegacyFormat(): Promise<void> {
    this.networkEntriesMap = {}

    for (const [network, networkMap] of Object.entries(this.networkAddressMap)) {
      const allEntries: AddressEntry[] = []
      for (const entries of Object.values(networkMap)) {
        for (const entry of entries) {
          const duplicate = allEntries.some(
            (existing) =>
              sameAddressIdentity(existing, entry) ||
              existing.email === entry.email ||
              normalizeName(existing.name) === normalizeName(entry.name),
          )
          if (!duplicate) allEntries.push(entry)
        }
      }
      this.networkEntriesMap[network] = allEntries
    }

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
    await this.initialize()
    const network = (await NetworkStorage.get().getNetwork()).name
    if (!this.networkEntriesMap[network]) {
      this.networkEntriesMap[network] = []
    }
    return this.networkEntriesMap[network]
  }

  public async getEntries(): Promise<AddressEntry[]> {
    return this.getCurrentNetworkEntries()
  }

  public async findByTag(tag: string): Promise<AddressEntry | undefined> {
    const entries = await this.getCurrentNetworkEntries()
    return entries.find((entry) => entry.tag === tag)
  }

  public async addEntry(entry: AddressEntry): Promise<void> {
    const entries = await this.getCurrentNetworkEntries()
    await this.validateDuplicateEntry(entry)
    entries.push(entry)
    await this.saveToStorage()
  }

  public async addEntries(entriesToAdd: AddressEntry[]): Promise<void> {
    const entries = await this.getCurrentNetworkEntries()
    for (const entry of entriesToAdd) {
      await this.validateDuplicateEntry(entry)
    }
    entries.push(...entriesToAdd)
    await this.saveToStorage()
  }

  public async upsertL1WalletContact(input: UpsertL1WalletContactInput): Promise<AddressEntry> {
    const entries = await this.getCurrentNetworkEntries()
    const now = Date.now()
    const incomingWallet: AddressEntryL1Wallet = {
      provider: input.provider,
      walletId: input.walletId,
      walletName: input.walletName,
      imageUrl: input.imageUrl,
      provenance: input.provenance,
      lastUsedAt: input.lastUsedAt ?? now,
    }
    const incoming: AddressEntry = {
      name: input.name,
      address: input.address,
      addressKind: "ethereum-l1",
      avatar:
        input.avatar ??
        (input.imageUrl
          ? {
              type: "image",
              url: input.imageUrl,
            }
          : undefined),
      l1Wallet: incomingWallet,
    }

    const existingIndex = entries.findIndex((entry) => sameL1WalletIdentity(entry, incoming))
    if (existingIndex === -1) {
      entries.push(incoming)
      await this.saveToStorage()
      return incoming
    }

    const existing = entries[existingIndex]
    const existingWallet = existing.l1Wallet
    const next: AddressEntry = {
      ...existing,
      name: existing.name || incoming.name,
      address: incoming.address,
      addressKind: "ethereum-l1",
      avatar: incoming.avatar ?? existing.avatar,
      l1Wallet: {
        provider: incomingWallet.provider || existingWallet?.provider || "unknown",
        walletId: incomingWallet.walletId ?? existingWallet?.walletId,
        walletName: incomingWallet.walletName ?? existingWallet?.walletName,
        imageUrl: incomingWallet.imageUrl ?? existingWallet?.imageUrl,
        provenance: strongerProvenance(existingWallet?.provenance, incomingWallet.provenance),
        lastUsedAt: Math.max(existingWallet?.lastUsedAt ?? 0, incomingWallet.lastUsedAt ?? now),
      },
    }

    entries[existingIndex] = next
    await this.saveToStorage()
    return next
  }

  public async modifyEntry(entry: AddressEntry, originalAddress: string): Promise<void> {
    const entries = await this.getCurrentNetworkEntries()
    const originalEntry = entries.find((e) => e.address === originalAddress)
    if (!originalEntry) throw new Error("Original entry not found")

    if (originalAddress !== entry.address) {
      await this.validateDuplicateEntryExcluding(entry, originalEntry)
    } else {
      await this.validateDuplicateNameExcluding(entry.name, originalEntry)
      if (entry.email) await this.validateDuplicateEmailExcluding(entry.email, originalEntry)
    }

    const index = entries.findIndex((e) => e.address === originalAddress)
    if (index !== -1) {
      entries[index] = entry
      await this.saveToStorage()
    }
  }

  public async modifyEntryFromRegistry(
    entry: AddressEntry,
    originalAddress: string,
  ): Promise<void> {
    const entries = await this.getCurrentNetworkEntries()
    const entryIndex = entries.findIndex((e) => e.address === originalAddress)
    if (entryIndex === -1) {
      const targetIndex = entries.findIndex(
        (e) => sameAddressIdentity(e, entry) && e.email === entry.email,
      )
      if (targetIndex !== -1) {
        entries[targetIndex] = entry
      } else {
        entries.push(entry)
      }
      await this.saveToStorage()
      return
    }

    if (originalAddress !== entry.address) {
      const conflictingEntry = entries.find(
        (e) => e.address === entry.address && e.address !== originalAddress,
      )
      if (conflictingEntry) {
        const network = (await NetworkStorage.get().getNetwork()).name
        const updatedEntries = entries.filter((e) => !sameAddressIdentity(e, conflictingEntry))
        this.networkEntriesMap[network] = updatedEntries
        const newEntryIndex = updatedEntries.findIndex((e) => e.address === originalAddress)
        if (newEntryIndex !== -1) updatedEntries[newEntryIndex] = entry
      } else {
        entries[entryIndex] = entry
      }
    } else {
      entries[entryIndex] = entry
    }

    await this.saveToStorage()
  }

  public async removeEntry(address: string): Promise<void> {
    const entries = await this.getCurrentNetworkEntries()
    const network = (await NetworkStorage.get().getNetwork()).name
    this.networkEntriesMap[network] = entries.filter((entry) => entry.address !== address)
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
    this.networkAddressMap = {}
    this.loadPromise = null
  }

  private async validateDuplicateEntry(entry: AddressEntry): Promise<void> {
    const entries = await this.getCurrentNetworkEntries()
    if (entries.some((e) => sameAddressIdentity(e, entry))) {
      throw new Error("Duplicate entry - address")
    }
    if (entries.some((e) => sameL1WalletIdentity(e, entry))) {
      throw new Error("Duplicate entry - l1 wallet")
    }
    if (entry.email && entries.some((e) => e.email === entry.email)) {
      throw new Error("Duplicate entry - email")
    }
    if (entry.tag && entries.some((e) => e.tag === entry.tag)) {
      throw new Error("Duplicate entry - tag")
    }
    await this.validateDuplicateName(entry.name)
  }

  private async validateDuplicateName(name: string): Promise<void> {
    const entries = await this.getCurrentNetworkEntries()
    const normalizedName = normalizeName(name)
    if (entries.some((e) => normalizeName(e.name) === normalizedName)) {
      throw new Error("Duplicate entry - name")
    }
  }

  private async validateDuplicateEntryExcluding(
    entry: AddressEntry,
    excludeEntry: AddressEntry,
  ): Promise<void> {
    const entries = await this.getCurrentNetworkEntries()
    if (entries.some((e) => sameAddressIdentity(e, entry) && e !== excludeEntry)) {
      throw new Error("Duplicate entry - address")
    }
    if (entries.some((e) => sameL1WalletIdentity(e, entry) && e !== excludeEntry)) {
      throw new Error("Duplicate entry - l1 wallet")
    }
    if (entry.email && entries.some((e) => e.email === entry.email && e !== excludeEntry)) {
      throw new Error("Duplicate entry - email")
    }
    if (entry.tag && entries.some((e) => e.tag === entry.tag && e !== excludeEntry)) {
      throw new Error("Duplicate entry - tag")
    }
    await this.validateDuplicateNameExcluding(entry.name, excludeEntry)
  }

  private async validateDuplicateNameExcluding(
    name: string,
    excludeEntry: AddressEntry,
  ): Promise<void> {
    const entries = await this.getCurrentNetworkEntries()
    const normalizedName = normalizeName(name)
    if (entries.some((e) => normalizeName(e.name) === normalizedName && e !== excludeEntry)) {
      throw new Error("Duplicate entry - name")
    }
  }

  private async validateDuplicateEmailExcluding(
    email: string,
    excludeEntry: AddressEntry,
  ): Promise<void> {
    const entries = await this.getCurrentNetworkEntries()
    if (entries.some((e) => e.email === email && e !== excludeEntry)) {
      throw new Error("Duplicate entry - email")
    }
  }
}
