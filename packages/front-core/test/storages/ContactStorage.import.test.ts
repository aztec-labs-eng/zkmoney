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

const ETH_A = "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01"
const ETH_B = "0x0123456789abCdEf0123456789aBcDeF01234567"

const resetSingletons = () => {
  // Singletons hold state across tests; reset between tests so each starts clean.
  ;(ContactStorage as unknown as { instance: ContactStorage | null }).instance = null
}

const setup = () => {
  resetSingletons()
  const adapter = new InMemoryStorage()
  const contactStorage = ContactStorage.get(adapter)
  return { adapter, contactStorage }
}

const l1Contact = (
  name: string,
  address: string,
  provider: string,
  provenance: "deposit-attested" | "saved-recipient",
  lastUsedAt?: number,
): Contact => ({
  name,
  address,
  addressKind: "ethereum-l1",
  l1Wallet: { provider, provenance, lastUsedAt },
})

describe("ContactStorage.importEntries (restore-only, non-throwing)", () => {
  beforeEach(() => {
    resetSingletons()
  })

  describe("baseline — the case addEntries throws on", () => {
    it("addEntries throws on a new-address-but-colliding-name contact (the behavior importEntries must NOT inherit)", async () => {
      const { contactStorage } = setup()
      await contactStorage.addEntry({ name: "Alice", address: ADDR_A })
      // Same name, different address: addEntries rejects the whole batch.
      await expect(
        contactStorage.addEntries([{ name: "Alice", address: ADDR_B }]),
      ).rejects.toThrow("Duplicate entry - name")
    })
  })

  describe("happy path", () => {
    it("imports N contacts into an empty store and returns N", async () => {
      const { contactStorage } = setup()
      const inserted = await contactStorage.importEntries([
        { name: "Alice", address: ADDR_A },
        { name: "Bob", address: ADDR_B },
        { name: "Carol", address: ADDR_C },
      ])
      expect(inserted).toBe(3)
      const entries = await contactStorage.getEntries()
      expect(entries.map((e) => e.address).sort()).toEqual([ADDR_A, ADDR_B, ADDR_C].sort())
    })
  })

  describe("name collision (the case addEntries drops)", () => {
    it("inserts a backed-up contact whose address is new but name collides — no throw, no dropped batch", async () => {
      const { contactStorage } = setup()
      await contactStorage.addEntry({ name: "Alice", address: ADDR_A })
      const inserted = await contactStorage.importEntries([{ name: "Alice", address: ADDR_B }])
      expect(inserted).toBe(1)
      const entries = await contactStorage.getEntries()
      expect(entries).toHaveLength(2)
      expect(entries.map((e) => e.address).sort()).toEqual([ADDR_A, ADDR_B].sort())
    })

    it("does not drop sibling rows in the same batch when one collides on name", async () => {
      const { contactStorage } = setup()
      await contactStorage.addEntry({ name: "Alice", address: ADDR_A })
      const inserted = await contactStorage.importEntries([
        { name: "Alice", address: ADDR_B }, // name collides, new address
        { name: "Carol", address: ADDR_C },
      ])
      expect(inserted).toBe(2)
      expect(await contactStorage.getEntries()).toHaveLength(3)
    })

    it("tolerates colliding tag and email without throwing", async () => {
      const { contactStorage } = setup()
      await contactStorage.addEntry({ name: "Alice", address: ADDR_A, tag: "shared", email: "a@x.io" })
      const inserted = await contactStorage.importEntries([
        { name: "Bob", address: ADDR_B, tag: "shared", email: "a@x.io" },
      ])
      expect(inserted).toBe(1)
      expect(await contactStorage.getEntries()).toHaveLength(2)
    })
  })

  describe("L2 address identity (on-device wins)", () => {
    it("skips an incoming contact whose L2 address is already present", async () => {
      const { contactStorage } = setup()
      await contactStorage.addEntry({ name: "Alice", address: ADDR_A, tag: "alice" })
      const inserted = await contactStorage.importEntries([
        { name: "Alice From Backup", address: ADDR_A, tag: "alice-backup" },
      ])
      expect(inserted).toBe(0)
      const entries = await contactStorage.getEntries()
      expect(entries).toHaveLength(1)
      // On-device row is unchanged — backup row does not overwrite it.
      expect(entries[0]?.name).toBe("Alice")
      expect(entries[0]?.tag).toBe("alice")
    })

    it("matches L2 address case-insensitively", async () => {
      const { contactStorage } = setup()
      await contactStorage.addEntry({ name: "Alice", address: ADDR_A.toLowerCase() })
      const inserted = await contactStorage.importEntries([
        { name: "Alice", address: ADDR_A.toUpperCase() },
      ])
      expect(inserted).toBe(0)
      expect(await contactStorage.getEntries()).toHaveLength(1)
    })
  })

  describe("L1 wallet identity (merge, never downgrade)", () => {
    it("merges an existing (provider, address): provenance upgrades saved-recipient → deposit-attested, lastUsedAt takes the max", async () => {
      const { contactStorage } = setup()
      await contactStorage.upsertL1WalletContact({
        name: "Rainbow",
        address: ETH_A,
        provider: "rainbow",
        provenance: "saved-recipient",
        lastUsedAt: 1_000,
      })
      const inserted = await contactStorage.importEntries([
        l1Contact("Rainbow", ETH_A, "rainbow", "deposit-attested", 5_000),
      ])
      // A merge is not a new row.
      expect(inserted).toBe(0)
      const entries = await contactStorage.getEntries()
      expect(entries).toHaveLength(1)
      expect(entries[0]?.l1Wallet?.provenance).toBe("deposit-attested")
      expect(entries[0]?.l1Wallet?.lastUsedAt).toBe(5_000)
    })

    it("never downgrades on-device deposit-attested provenance from a backed-up saved-recipient row", async () => {
      const { contactStorage } = setup()
      await contactStorage.upsertL1WalletContact({
        name: "Rainbow",
        address: ETH_A,
        provider: "rainbow",
        provenance: "deposit-attested",
        lastUsedAt: 9_000,
      })
      await contactStorage.importEntries([
        l1Contact("Rainbow", ETH_A, "rainbow", "saved-recipient", 1_000),
      ])
      const entries = await contactStorage.getEntries()
      expect(entries[0]?.l1Wallet?.provenance).toBe("deposit-attested")
      expect(entries[0]?.l1Wallet?.lastUsedAt).toBe(9_000)
    })

    it("inserts a backed-up L1 row whose (provider, address) is new", async () => {
      const { contactStorage } = setup()
      await contactStorage.upsertL1WalletContact({
        name: "Rainbow",
        address: ETH_A,
        provider: "rainbow",
        provenance: "deposit-attested",
      })
      const inserted = await contactStorage.importEntries([
        l1Contact("MetaMask", ETH_A, "metamask", "saved-recipient"),
      ])
      expect(inserted).toBe(1)
      const entries = await contactStorage.getEntries()
      expect(entries).toHaveLength(2)
      expect(entries.map((e) => e.l1Wallet?.provider).sort()).toEqual(["metamask", "rainbow"])
    })
  })

  describe("idempotency", () => {
    it("importing the same set twice inserts 0 on the second run", async () => {
      const { contactStorage } = setup()
      const batch: Contact[] = [
        { name: "Alice", address: ADDR_A },
        { name: "Bob", address: ADDR_B },
        l1Contact("Rainbow", ETH_A, "rainbow", "deposit-attested", 2_000),
      ]
      expect(await contactStorage.importEntries(batch)).toBe(3)
      expect(await contactStorage.importEntries(batch)).toBe(0)
      expect(await contactStorage.getEntries()).toHaveLength(3)
    })
  })

  describe("persistence / integration", () => {
    it("persists once so getEntries (and a reload) reflect the merged list", async () => {
      const { adapter, contactStorage } = setup()
      await contactStorage.addEntry({ name: "OnDevice", address: ADDR_A })
      await contactStorage.importEntries([
        { name: "Backup1", address: ADDR_B },
        l1Contact("Rainbow", ETH_B, "rainbow", "deposit-attested"),
      ])

      const entries = await contactStorage.getEntries()
      expect(entries.map((e) => e.address).sort()).toEqual([ADDR_A, ADDR_B, ETH_B].sort())

      // A fresh instance over the same adapter sees the persisted merge.
      resetSingletons()
      const reloaded = ContactStorage.get(adapter)
      const reloadedEntries = await reloaded.getEntries()
      expect(reloadedEntries.map((e) => e.address).sort()).toEqual([ADDR_A, ADDR_B, ETH_B].sort())
    })

    it("does not persist when nothing was inserted (whole batch already present)", async () => {
      const { adapter, contactStorage } = setup()
      await contactStorage.addEntry({ name: "Alice", address: ADDR_A })
      const before = adapter.raw(CONTACT_STORAGE_KEY)
      const inserted = await contactStorage.importEntries([{ name: "Alice2", address: ADDR_A }])
      expect(inserted).toBe(0)
      // Unchanged on disk — no rewrite for a pure no-op import.
      expect(adapter.raw(CONTACT_STORAGE_KEY)).toBe(before)
    })
  })
})
