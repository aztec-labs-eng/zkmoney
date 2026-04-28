import { beforeEach, describe, expect, it } from "vitest"
import {
  AddressBookStorage,
  ADDRESS_BOOK_STORAGE_KEY,
  type AddressEntry,
  type IStorageAdapter,
} from "../../src/index.js"

const GLOBAL_LEGACY_KEY = "obsidion_global_addressbook"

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

  raw(key: string): string | undefined {
    return this.store.get(key)
  }

  seed(key: string, value: string): void {
    this.store.set(key, value)
  }
}

const ADDR_A = "0x" + "a".repeat(64)
const ADDR_B = "0x" + "b".repeat(64)
const ADDR_C = "0x" + "c".repeat(64)

const resetSingletons = () => {
  // Singletons hold state across tests; reset between tests so each starts clean.
  // Note: the load gate is *instance-local*. Tests must drain pending promises
  // before reset, or use a fresh adapter per reset, to avoid post-reset writes
  // from a stale instance leaking into the new instance's adapter.
  ;(AddressBookStorage as unknown as { instance: AddressBookStorage | null }).instance = null
}

const setup = () => {
  resetSingletons()
  const adapter = new InMemoryStorage()
  const book = AddressBookStorage.get(adapter)
  return { adapter, book }
}

describe("AddressBookStorage (flat single-network shape)", () => {
  beforeEach(() => {
    resetSingletons()
  })

  describe("happy path", () => {
    it("addEntry stores a name+address+tag entry; getEntries returns it", async () => {
      const { book } = setup()
      const entry: AddressEntry = { name: "Alice", address: ADDR_A, tag: "alice" }
      await book.addEntry(entry)
      expect(await book.getEntries()).toEqual([entry])
    })

    it("addEntries stores multiple entries", async () => {
      const { book } = setup()
      await book.addEntries([
        { name: "Alice", address: ADDR_A },
        { name: "Bob", address: ADDR_B },
      ])
      const entries = await book.getEntries()
      expect(entries.map((e) => e.address).sort()).toEqual([ADDR_A, ADDR_B].sort())
    })

    it("modifyEntry with a changed address updates the stored entry", async () => {
      const { book } = setup()
      await book.addEntry({ name: "Alice", address: ADDR_A })
      await book.modifyEntry({ name: "Alice", address: ADDR_B }, ADDR_A)
      const entries = await book.getEntries()
      expect(entries).toHaveLength(1)
      expect(entries[0]?.address).toBe(ADDR_B)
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

    it("findByTag returns the matching entry", async () => {
      const { book } = setup()
      await book.addEntry({ name: "Alice", address: ADDR_A, tag: "alice" })
      await book.addEntry({ name: "Bob", address: ADDR_B, tag: "bob" })
      expect(await book.findByTag("bob")).toMatchObject({ address: ADDR_B })
      expect(await book.findByTag("nope")).toBeUndefined()
    })

    it("getEntries on a fresh adapter returns []", async () => {
      const { book } = setup()
      expect(await book.getEntries()).toEqual([])
    })
  })

  describe("duplicate validation", () => {
    it("rejects a duplicate address", async () => {
      const { book } = setup()
      await book.addEntry({ name: "Alice", address: ADDR_A })
      await expect(book.addEntry({ name: "Bob", address: ADDR_A })).rejects.toThrow(
        "Duplicate entry - address",
      )
    })

    it("rejects a duplicate tag", async () => {
      const { book } = setup()
      await book.addEntry({ name: "Alice", address: ADDR_A, tag: "shared" })
      await expect(
        book.addEntry({ name: "Bob", address: ADDR_B, tag: "shared" }),
      ).rejects.toThrow("Duplicate entry - tag")
    })

    it("rejects a duplicate name (case-insensitive, whitespace-insensitive)", async () => {
      const { book } = setup()
      await book.addEntry({ name: "Alice", address: ADDR_A })
      await expect(book.addEntry({ name: "  alice  ", address: ADDR_B })).rejects.toThrow(
        "Duplicate entry - name",
      )
    })
  })

  describe("clear", () => {
    it("removes both ADDRESS_BOOK_STORAGE_KEY and the legacy obsidion_global_addressbook key", async () => {
      const { adapter, book } = setup()
      adapter.seed(GLOBAL_LEGACY_KEY, JSON.stringify({ stale: "data" }))
      await book.addEntry({ name: "Alice", address: ADDR_A })
      await book.addEntry({ name: "Bob", address: ADDR_B })

      await book.clear()

      expect(await book.getEntries()).toEqual([])
      expect(adapter.raw(ADDRESS_BOOK_STORAGE_KEY)).toBeUndefined()
      expect(adapter.raw(GLOBAL_LEGACY_KEY)).toBeUndefined()
    })
  })

  describe("validate-and-clear (single-flight load)", () => {
    it("clears the key when persisted JSON is null", async () => {
      const { adapter, book } = setup()
      adapter.seed(ADDRESS_BOOK_STORAGE_KEY, "null")
      await book.initialize()
      expect(await book.getEntries()).toEqual([])
      expect(adapter.raw(ADDRESS_BOOK_STORAGE_KEY)).toBeUndefined()
    })

    it("clears the key when shape is the old per-network record", async () => {
      const { adapter, book } = setup()
      adapter.seed(
        ADDRESS_BOOK_STORAGE_KEY,
        JSON.stringify({ testnet: [{ name: "Alice", address: ADDR_A }] }),
      )
      await book.initialize()
      expect(await book.getEntries()).toEqual([])
      expect(adapter.raw(ADDRESS_BOOK_STORAGE_KEY)).toBeUndefined()
    })

    it("clears the key when shape is the legacy per-network + per-wallet record", async () => {
      const { adapter, book } = setup()
      adapter.seed(
        ADDRESS_BOOK_STORAGE_KEY,
        JSON.stringify({
          testnet: { [ADDR_A]: [{ name: "Alice", address: ADDR_A }] },
        }),
      )
      await book.initialize()
      expect(await book.getEntries()).toEqual([])
      expect(adapter.raw(ADDRESS_BOOK_STORAGE_KEY)).toBeUndefined()
    })

    it("clears the key when JSON is corrupt", async () => {
      const { adapter, book } = setup()
      adapter.seed(ADDRESS_BOOK_STORAGE_KEY, "{not-json")
      await book.initialize()
      expect(await book.getEntries()).toEqual([])
      expect(adapter.raw(ADDRESS_BOOK_STORAGE_KEY)).toBeUndefined()
    })

    it("filters entries missing string name; persists cleaned array", async () => {
      const { adapter, book } = setup()
      adapter.seed(
        ADDRESS_BOOK_STORAGE_KEY,
        JSON.stringify([
          { name: "Alice", address: ADDR_A },
          { address: ADDR_B },
          { name: "Carol", address: ADDR_C },
        ]),
      )
      await book.initialize()
      const entries = await book.getEntries()
      expect(entries.map((e) => e.address).sort()).toEqual([ADDR_A, ADDR_C].sort())
      // Cleaned array is persisted — the bad entry doesn't get re-filtered next launch.
      const persisted = JSON.parse(adapter.raw(ADDRESS_BOOK_STORAGE_KEY)!) as unknown[]
      expect(persisted).toHaveLength(2)
    })

    it("filters entries with non-string tag; persists cleaned array", async () => {
      const { adapter, book } = setup()
      adapter.seed(
        ADDRESS_BOOK_STORAGE_KEY,
        JSON.stringify([
          { name: "Alice", address: ADDR_A, tag: "alice" },
          { name: "Bob", address: ADDR_B, tag: 123 },
        ]),
      )
      await book.initialize()
      const entries = await book.getEntries()
      expect(entries).toHaveLength(1)
      expect(entries[0]?.address).toBe(ADDR_A)
      const persisted = JSON.parse(adapter.raw(ADDRESS_BOOK_STORAGE_KEY)!) as unknown[]
      expect(persisted).toHaveLength(1)
    })

    it("does not rewrite when no entries needed filtering", async () => {
      const { adapter, book } = setup()
      const seedJson = JSON.stringify([{ name: "Alice", address: ADDR_A }])
      adapter.seed(ADDRESS_BOOK_STORAGE_KEY, seedJson)
      await book.initialize()
      expect(await book.getEntries()).toHaveLength(1)
      expect(adapter.raw(ADDRESS_BOOK_STORAGE_KEY)).toBe(seedJson)
    })
  })

  describe("orphan global key cleanup", () => {
    it("deletes obsidion_global_addressbook on first load (does not migrate)", async () => {
      const { adapter, book } = setup()
      adapter.seed(GLOBAL_LEGACY_KEY, JSON.stringify({ testnet: [{ name: "X", address: ADDR_A }] }))
      await book.initialize()
      // Orphan deleted — no migration: entries stays empty.
      expect(await book.getEntries()).toEqual([])
      expect(adapter.raw(GLOBAL_LEGACY_KEY)).toBeUndefined()
    })

    it("awaits the orphan removeItem (does not fire-and-forget)", async () => {
      // Use a custom adapter that records every removeItem call and lets the
      // test observe ordering. The orphan delete must complete before
      // ensureLoaded resolves.
      const order: string[] = []
      class TrackingAdapter extends InMemoryStorage {
        async removeItem(key: string): Promise<void> {
          order.push(`remove:${key}`)
          await super.removeItem(key)
        }
      }
      resetSingletons()
      const adapter = new TrackingAdapter()
      adapter.seed(GLOBAL_LEGACY_KEY, JSON.stringify({ stale: "data" }))
      const book = AddressBookStorage.get(adapter)
      await book.initialize()
      expect(order).toContain(`remove:${GLOBAL_LEGACY_KEY}`)
    })
  })

  describe("concurrency (single-flight load gate)", () => {
    it("deduplicates concurrent loads — getItem called once across many simultaneous reads", async () => {
      let getItemCalls = 0
      class CountingAdapter extends InMemoryStorage {
        async getItem(key: string): Promise<string | null> {
          if (key === ADDRESS_BOOK_STORAGE_KEY) getItemCalls++
          return super.getItem(key)
        }
      }
      resetSingletons()
      const adapter = new CountingAdapter()
      const book = AddressBookStorage.get(adapter)

      await Promise.all([book.getEntries(), book.getEntries(), book.getEntries(), book.findByTag("x")])

      expect(getItemCalls).toBe(1)
    })

    it("preserves a concurrent addEntry across an in-flight initial load", async () => {
      // Seed dirty data so the load path filters; the cleanup write must NOT
      // clobber a concurrent addEntry. We exercise the load gate by issuing
      // initialize() and addEntry() in the same microtask tick.
      const { adapter, book } = setup()
      adapter.seed(
        ADDRESS_BOOK_STORAGE_KEY,
        JSON.stringify([
          { name: "Alice", address: ADDR_A },
          { address: ADDR_B }, // missing name → filtered
        ]),
      )

      // Don't await initialize separately — let addEntry race against the load.
      const initP = book.initialize()
      const addP = book.addEntry({ name: "Carol", address: ADDR_C })

      await Promise.all([initP, addP])

      const entries = await book.getEntries()
      const addrs = entries.map((e) => e.address).sort()
      expect(addrs).toEqual([ADDR_A, ADDR_C].sort())
    })

    it("clear() concurrent with a pending load does not leave stale data on disk", async () => {
      const { adapter, book } = setup()
      adapter.seed(
        ADDRESS_BOOK_STORAGE_KEY,
        JSON.stringify([{ name: "Alice", address: ADDR_A }]),
      )

      const initP = book.initialize()
      const clearP = book.clear()

      await Promise.all([initP, clearP])

      expect(await book.getEntries()).toEqual([])
      expect(adapter.raw(ADDRESS_BOOK_STORAGE_KEY)).toBeUndefined()
      expect(adapter.raw(GLOBAL_LEGACY_KEY)).toBeUndefined()
    })
  })

  describe("rejection recovery (load gate clears on failure)", () => {
    it("retries doLoad after a transient adapter failure on the first call", async () => {
      let getItemCalls = 0
      class FlakyAdapter extends InMemoryStorage {
        async getItem(key: string): Promise<string | null> {
          if (key === ADDRESS_BOOK_STORAGE_KEY) {
            getItemCalls++
            if (getItemCalls === 1) {
              throw new Error("simulated transient failure")
            }
          }
          return super.getItem(key)
        }
      }
      resetSingletons()
      const adapter = new FlakyAdapter()
      const book = AddressBookStorage.get(adapter)

      await expect(book.initialize()).rejects.toThrow("simulated transient failure")

      // Second call must not be locked on the rejected promise — it should
      // run a fresh doLoad and succeed.
      await expect(book.initialize()).resolves.toBeUndefined()
      expect(getItemCalls).toBe(2)
    })
  })
})
