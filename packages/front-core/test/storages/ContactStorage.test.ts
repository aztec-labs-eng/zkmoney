import { beforeEach, describe, expect, it } from "vitest"
import {
  ContactStorage,
  CONTACT_STORAGE_KEY,
  type Contact,
  type IStorageAdapter,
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
  ;(ContactStorage as unknown as { instance: ContactStorage | null }).instance = null
}

const setup = () => {
  resetSingletons()
  const adapter = new InMemoryStorage()
  const contactStorage = ContactStorage.get(adapter)
  return { adapter, contactStorage }
}

describe("ContactStorage (flat single-network shape)", () => {
  it("CONTACT_STORAGE_KEY pins to the literal string \"obsidion_contacts\"", () => {
    expect(CONTACT_STORAGE_KEY).toBe("obsidion_contacts")
  })

  it("addEntry persists under the literal key \"obsidion_contacts\"", async () => {
    resetSingletons()
    const adapter = new InMemoryStorage()
    const contactStorage = ContactStorage.get(adapter)
    await contactStorage.addEntry({ name: "Alice", address: ADDR_A })
    const persisted = adapter.raw("obsidion_contacts")
    expect(persisted).toBeDefined()
    expect(JSON.parse(persisted!)).toEqual([{ name: "Alice", address: ADDR_A }])
  })

  it("does NOT read from the legacy \"obsidion_addressbook\" key (no migration)", async () => {
    resetSingletons()
    const adapter = new InMemoryStorage()
    adapter.seed(
      "obsidion_addressbook",
      JSON.stringify([{ name: "Stale", address: ADDR_A }]),
    )
    const contactStorage = ContactStorage.get(adapter)
    expect(await contactStorage.getEntries()).toEqual([])
    // Old key remains untouched.
    expect(adapter.raw("obsidion_addressbook")).toBeDefined()
  })

  beforeEach(() => {
    resetSingletons()
  })

  describe("happy path", () => {
    it("addEntry stores a name+address+tag entry; getEntries returns it", async () => {
      const { contactStorage } = setup()
      const entry: Contact = { name: "Alice", address: ADDR_A, tag: "alice" }
      await contactStorage.addEntry(entry)
      expect(await contactStorage.getEntries()).toEqual([entry])
    })

    it("addEntries stores multiple entries", async () => {
      const { contactStorage } = setup()
      await contactStorage.addEntries([
        { name: "Alice", address: ADDR_A },
        { name: "Bob", address: ADDR_B },
      ])
      const entries = await contactStorage.getEntries()
      expect(entries.map((e) => e.address).sort()).toEqual([ADDR_A, ADDR_B].sort())
    })

    it("modifyEntry with a changed address updates the stored entry", async () => {
      const { contactStorage } = setup()
      await contactStorage.addEntry({ name: "Alice", address: ADDR_A })
      await contactStorage.modifyEntry({ name: "Alice", address: ADDR_B }, ADDR_A)
      const entries = await contactStorage.getEntries()
      expect(entries).toHaveLength(1)
      expect(entries[0]?.address).toBe(ADDR_B)
    })

    it("removeEntry deletes the entry by address", async () => {
      const { contactStorage } = setup()
      await contactStorage.addEntry({ name: "Alice", address: ADDR_A })
      await contactStorage.addEntry({ name: "Bob", address: ADDR_B })
      await contactStorage.removeEntry(ADDR_A)
      const entries = await contactStorage.getEntries()
      expect(entries).toHaveLength(1)
      expect(entries[0]?.address).toBe(ADDR_B)
    })

    it("findByTag returns the matching entry", async () => {
      const { contactStorage } = setup()
      await contactStorage.addEntry({ name: "Alice", address: ADDR_A, tag: "alice" })
      await contactStorage.addEntry({ name: "Bob", address: ADDR_B, tag: "bob" })
      expect(await contactStorage.findByTag("bob")).toMatchObject({ address: ADDR_B })
      expect(await contactStorage.findByTag("nope")).toBeUndefined()
    })

    it("getEntries on a fresh adapter returns []", async () => {
      const { contactStorage } = setup()
      expect(await contactStorage.getEntries()).toEqual([])
    })
  })

  describe("duplicate validation", () => {
    it("rejects a duplicate address", async () => {
      const { contactStorage } = setup()
      await contactStorage.addEntry({ name: "Alice", address: ADDR_A })
      await expect(contactStorage.addEntry({ name: "Bob", address: ADDR_A })).rejects.toThrow(
        "Duplicate entry - address",
      )
    })

    it("rejects a duplicate tag", async () => {
      const { contactStorage } = setup()
      await contactStorage.addEntry({ name: "Alice", address: ADDR_A, tag: "shared" })
      await expect(
        contactStorage.addEntry({ name: "Bob", address: ADDR_B, tag: "shared" }),
      ).rejects.toThrow("Duplicate entry - tag")
    })

    it("rejects a duplicate name (case-insensitive, whitespace-insensitive)", async () => {
      const { contactStorage } = setup()
      await contactStorage.addEntry({ name: "Alice", address: ADDR_A })
      await expect(contactStorage.addEntry({ name: "  alice  ", address: ADDR_B })).rejects.toThrow(
        "Duplicate entry - name",
      )
    })
  })

  describe("clear", () => {
    it("removes CONTACT_STORAGE_KEY", async () => {
      const { adapter, contactStorage } = setup()
      await contactStorage.addEntry({ name: "Alice", address: ADDR_A })
      await contactStorage.addEntry({ name: "Bob", address: ADDR_B })

      await contactStorage.clear()

      expect(await contactStorage.getEntries()).toEqual([])
      expect(adapter.raw(CONTACT_STORAGE_KEY)).toBeUndefined()
    })
  })

  describe("validate-and-clear (single-flight load)", () => {
    it("clears the key when persisted JSON is null", async () => {
      const { adapter, contactStorage } = setup()
      adapter.seed(CONTACT_STORAGE_KEY, "null")
      await contactStorage.initialize()
      expect(await contactStorage.getEntries()).toEqual([])
      expect(adapter.raw(CONTACT_STORAGE_KEY)).toBeUndefined()
    })

    it("clears the key when shape is the old per-network record", async () => {
      const { adapter, contactStorage } = setup()
      adapter.seed(
        CONTACT_STORAGE_KEY,
        JSON.stringify({ testnet: [{ name: "Alice", address: ADDR_A }] }),
      )
      await contactStorage.initialize()
      expect(await contactStorage.getEntries()).toEqual([])
      expect(adapter.raw(CONTACT_STORAGE_KEY)).toBeUndefined()
    })

    it("clears the key when shape is the legacy per-network + per-wallet record", async () => {
      const { adapter, contactStorage } = setup()
      adapter.seed(
        CONTACT_STORAGE_KEY,
        JSON.stringify({
          testnet: { [ADDR_A]: [{ name: "Alice", address: ADDR_A }] },
        }),
      )
      await contactStorage.initialize()
      expect(await contactStorage.getEntries()).toEqual([])
      expect(adapter.raw(CONTACT_STORAGE_KEY)).toBeUndefined()
    })

    it("clears the key when JSON is corrupt", async () => {
      const { adapter, contactStorage } = setup()
      adapter.seed(CONTACT_STORAGE_KEY, "{not-json")
      await contactStorage.initialize()
      expect(await contactStorage.getEntries()).toEqual([])
      expect(adapter.raw(CONTACT_STORAGE_KEY)).toBeUndefined()
    })

    it("filters entries missing string name; persists cleaned array", async () => {
      const { adapter, contactStorage } = setup()
      adapter.seed(
        CONTACT_STORAGE_KEY,
        JSON.stringify([
          { name: "Alice", address: ADDR_A },
          { address: ADDR_B },
          { name: "Carol", address: ADDR_C },
        ]),
      )
      await contactStorage.initialize()
      const entries = await contactStorage.getEntries()
      expect(entries.map((e) => e.address).sort()).toEqual([ADDR_A, ADDR_C].sort())
      // Cleaned array is persisted — the bad entry doesn't get re-filtered next launch.
      const persisted = JSON.parse(adapter.raw(CONTACT_STORAGE_KEY)!) as unknown[]
      expect(persisted).toHaveLength(2)
    })

    it("filters entries with non-string tag; persists cleaned array", async () => {
      const { adapter, contactStorage } = setup()
      adapter.seed(
        CONTACT_STORAGE_KEY,
        JSON.stringify([
          { name: "Alice", address: ADDR_A, tag: "alice" },
          { name: "Bob", address: ADDR_B, tag: 123 },
        ]),
      )
      await contactStorage.initialize()
      const entries = await contactStorage.getEntries()
      expect(entries).toHaveLength(1)
      expect(entries[0]?.address).toBe(ADDR_A)
      const persisted = JSON.parse(adapter.raw(CONTACT_STORAGE_KEY)!) as unknown[]
      expect(persisted).toHaveLength(1)
    })

    it("does not rewrite when no entries needed filtering", async () => {
      const { adapter, contactStorage } = setup()
      const seedJson = JSON.stringify([{ name: "Alice", address: ADDR_A }])
      adapter.seed(CONTACT_STORAGE_KEY, seedJson)
      await contactStorage.initialize()
      expect(await contactStorage.getEntries()).toHaveLength(1)
      expect(adapter.raw(CONTACT_STORAGE_KEY)).toBe(seedJson)
    })
  })

  describe("concurrency (single-flight load gate)", () => {
    it("deduplicates concurrent loads — getItem called once across many simultaneous reads", async () => {
      let getItemCalls = 0
      class CountingAdapter extends InMemoryStorage {
        async getItem(key: string): Promise<string | null> {
          if (key === CONTACT_STORAGE_KEY) getItemCalls++
          return super.getItem(key)
        }
      }
      resetSingletons()
      const adapter = new CountingAdapter()
      const contactStorage = ContactStorage.get(adapter)

      await Promise.all([
        contactStorage.getEntries(),
        contactStorage.getEntries(),
        contactStorage.getEntries(),
        contactStorage.findByTag("x"),
      ])

      expect(getItemCalls).toBe(1)
    })

    it("preserves a concurrent addEntry across an in-flight initial load", async () => {
      // Seed dirty data so the load path filters; the cleanup write must NOT
      // clobber a concurrent addEntry. We exercise the load gate by issuing
      // initialize() and addEntry() in the same microtask tick.
      const { adapter, contactStorage } = setup()
      adapter.seed(
        CONTACT_STORAGE_KEY,
        JSON.stringify([
          { name: "Alice", address: ADDR_A },
          { address: ADDR_B }, // missing name → filtered
        ]),
      )

      // Don't await initialize separately — let addEntry race against the load.
      const initP = contactStorage.initialize()
      const addP = contactStorage.addEntry({ name: "Carol", address: ADDR_C })

      await Promise.all([initP, addP])

      const entries = await contactStorage.getEntries()
      const addrs = entries.map((e) => e.address).sort()
      expect(addrs).toEqual([ADDR_A, ADDR_C].sort())
    })

    it("clear() concurrent with a pending load does not leave stale data on disk", async () => {
      const { adapter, contactStorage } = setup()
      adapter.seed(
        CONTACT_STORAGE_KEY,
        JSON.stringify([{ name: "Alice", address: ADDR_A }]),
      )

      const initP = contactStorage.initialize()
      const clearP = contactStorage.clear()

      await Promise.all([initP, clearP])

      expect(await contactStorage.getEntries()).toEqual([])
      expect(adapter.raw(CONTACT_STORAGE_KEY)).toBeUndefined()
    })
  })

  describe("rejection recovery (load gate clears on failure)", () => {
    it("retries doLoad after a transient adapter failure on the first call", async () => {
      let getItemCalls = 0
      class FlakyAdapter extends InMemoryStorage {
        async getItem(key: string): Promise<string | null> {
          if (key === CONTACT_STORAGE_KEY) {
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
      const contactStorage = ContactStorage.get(adapter)

      await expect(contactStorage.initialize()).rejects.toThrow("simulated transient failure")

      // Second call must not be locked on the rejected promise — it should
      // run a fresh doLoad and succeed.
      await expect(contactStorage.initialize()).resolves.toBeUndefined()
      expect(getItemCalls).toBe(2)
    })
  })
})
