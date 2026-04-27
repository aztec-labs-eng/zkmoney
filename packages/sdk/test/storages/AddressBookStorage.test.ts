import { beforeEach, describe, expect, it } from "vitest"
import { Network } from "@obsidion/contracts"
import {
  AddressBookStorage,
  ADDRESS_BOOK_STORAGE_KEY,
  GLOBAL_ADDRESS_BOOK_STORAGE_KEY,
  NETWORK_STORAGE_KEY,
  NetworkStorage,
  type AddressEntry,
  type IStorageAdapter,
  type NetworkConfig,
} from "../../src/index.js"

class InMemoryStorage implements IStorageAdapter {
  private store = new Map<string, string>()

  async getItem(key: string): Promise<string | null> {
    return this.store.has(key) ? this.store.get(key)! : null
  }

  async setItem(key: string, value: string): Promise<void> {
    this.store.set(key, value)
  }

  async removeItem(key: string): Promise<void> {
    this.store.delete(key)
  }

  async clear(): Promise<void> {
    this.store.clear()
  }

  // Test-only helpers
  raw(key: string): string | undefined {
    return this.store.get(key)
  }
}

const TEST_NETWORK: NetworkConfig = {
  name: "test-network",
  displayName: "Test",
  description: "test",
  id: "0xtest",
  type: Network.SANDBOX,
  nodeUrl: "http://localhost:8080",
  l1RpcUrl: "http://localhost:8545",
  current: true,
}

const ADDR_A = "0x" + "a".repeat(64)
const ADDR_B = "0x" + "b".repeat(64)
const ADDR_C = "0x" + "c".repeat(64)

const seedNetwork = (adapter: InMemoryStorage) => {
  adapter["store"].set(
    NETWORK_STORAGE_KEY,
    JSON.stringify({ [TEST_NETWORK.name]: TEST_NETWORK }),
  )
}

const resetSingletons = () => {
  // Singletons hold state across tests; reset between tests so each starts clean.
  ;(NetworkStorage as unknown as { instance: NetworkStorage | null }).instance = null
  ;(AddressBookStorage as unknown as { instance: AddressBookStorage | null }).instance = null
}

const setup = () => {
  resetSingletons()
  const adapter = new InMemoryStorage()
  seedNetwork(adapter)
  NetworkStorage.get(adapter, { env: "development" })
  const book = AddressBookStorage.get(adapter)
  return { adapter, book }
}

describe("AddressBookStorage (post-email-binding)", () => {
  beforeEach(() => {
    resetSingletons()
  })

  it("addEntry stores a name+address+tag entry and getEntries returns it", async () => {
    const { book } = setup()
    const entry: AddressEntry = { name: "Alice", address: ADDR_A, tag: "alice" }

    await book.addEntry(entry)

    const entries = await book.getEntries()
    expect(entries).toEqual([entry])
  })

  it("modifyEntry with a changed address updates the stored entry", async () => {
    const { book } = setup()
    await book.addEntry({ name: "Alice", address: ADDR_A })

    await book.modifyEntry({ name: "Alice", address: ADDR_B }, ADDR_A)

    const entries = await book.getEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0]?.address).toBe(ADDR_B)
  })

  it("addEntry rejects a duplicate address on the same network", async () => {
    const { book } = setup()
    await book.addEntry({ name: "Alice", address: ADDR_A })

    await expect(book.addEntry({ name: "Bob", address: ADDR_A })).rejects.toThrow(
      "Duplicate entry - address",
    )
  })

  it("addEntry rejects a duplicate tag on the same network", async () => {
    const { book } = setup()
    await book.addEntry({ name: "Alice", address: ADDR_A, tag: "shared" })

    await expect(
      book.addEntry({ name: "Bob", address: ADDR_B, tag: "shared" }),
    ).rejects.toThrow("Duplicate entry - tag")
  })

  it("getEntries returns [] for a network with no entries", async () => {
    const { book } = setup()
    expect(await book.getEntries()).toEqual([])
  })

  it("removeEntry deletes the entry by address", async () => {
    const { book } = setup()
    await book.addEntry({ name: "Alice", address: ADDR_A })
    await book.addEntry({ name: "Bob", address: ADDR_B })

    await book.removeEntry(ADDR_A)

    const entries = await book.getEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0]?.address).toBe(ADDR_B)
  })

  it("findByTag returns the entry with the matching tag", async () => {
    const { book } = setup()
    await book.addEntry({ name: "Alice", address: ADDR_A, tag: "alice" })
    await book.addEntry({ name: "Bob", address: ADDR_B, tag: "bob" })

    expect(await book.findByTag("bob")).toMatchObject({ address: ADDR_B })
    expect(await book.findByTag("nope")).toBeUndefined()
  })

  it("legacy on-disk entries with email/verified/autoAdded fields parse without error and the extras persist on the returned object (not stripped)", async () => {
    resetSingletons()
    const adapter = new InMemoryStorage()
    seedNetwork(adapter)

    // Pre-seed storage with a legacy entry shape that includes email/verified/autoAdded
    const legacy = {
      [TEST_NETWORK.name]: [
        {
          name: "Legacy",
          address: ADDR_A,
          email: "legacy@example.com",
          verified: true,
          autoAdded: true,
        },
      ],
    }
    adapter["store"].set(GLOBAL_ADDRESS_BOOK_STORAGE_KEY, JSON.stringify(legacy))

    NetworkStorage.get(adapter, { env: "development" })
    const book = AddressBookStorage.get(adapter)
    await book.initialize()

    const entries = await book.getEntries()
    expect(entries).toHaveLength(1)
    // Storage round-trips parsed objects whole; extras are still present at runtime even though
    // the AddressEntry type doesn't list them. Surviving code paths just don't read them.
    const raw = entries[0] as AddressEntry & { email?: string; verified?: boolean; autoAdded?: boolean }
    expect(raw.address).toBe(ADDR_A)
    expect(raw.email).toBe("legacy@example.com")
    expect(raw.verified).toBe(true)
    expect(raw.autoAdded).toBe(true)
  })

  it("two contacts with the same legacy email field but different address+tag now coexist (duplicate-email validation removed)", async () => {
    const { book } = setup()
    // Cast to "AddressEntry & { email }" to demonstrate that even if a caller passes legacy email,
    // the new validation no longer rejects on duplicate email.
    type LegacyEntry = AddressEntry & { email?: string }
    const a: LegacyEntry = { name: "Alice", address: ADDR_A, email: "shared@example.com" }
    const b: LegacyEntry = { name: "Bob", address: ADDR_B, email: "shared@example.com" }

    await book.addEntry(a)
    await book.addEntry(b)

    const entries = await book.getEntries()
    expect(entries).toHaveLength(2)
    expect(entries.map((e) => e.address)).toEqual([ADDR_A, ADDR_B])
  })

  it("clear removes all entries and storage keys", async () => {
    const { adapter, book } = setup()
    await book.addEntry({ name: "Alice", address: ADDR_A })
    await book.addEntry({ name: "Bob", address: ADDR_B })
    await book.addEntry({ name: "Carol", address: ADDR_C })

    await book.clear()

    expect(await book.getEntries()).toEqual([])
    expect(adapter.raw(GLOBAL_ADDRESS_BOOK_STORAGE_KEY)).toBeUndefined()
    expect(adapter.raw(ADDRESS_BOOK_STORAGE_KEY)).toBeUndefined()
  })
})
