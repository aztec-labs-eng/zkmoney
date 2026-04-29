import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { IStorageAdapter } from "../../src/backend/storages/adapter"

// Mock NetworkStorage to return a stable network name. The storage's
// per-network partitioning is exercised via the second describe block by
// flipping the mock return value mid-test.
let mockNetworkName = "testnet"
vi.mock("../../src/backend/storages/NetworkStorage", () => ({
  NetworkStorage: {
    get: vi.fn(() => ({
      getNetwork: vi.fn(async () => ({ name: mockNetworkName })),
    })),
  },
}))

// Import after mocking so the real LinkedWalletStorage picks up the mock.
import { LinkedWalletStorage } from "../../src/backend/storages/LinkedWalletStorage"
import type { LinkedWalletRecord } from "../../src/backend/storages/LinkedWalletStorage"
import { LINKED_WALLETS_STORAGE_KEY } from "../../src/backend/storages/constants"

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
}

function fresh(): { adapter: InMemoryStorage; storage: LinkedWalletStorage } {
  LinkedWalletStorage.resetForTests()
  const adapter = new InMemoryStorage()
  return { adapter, storage: LinkedWalletStorage.get(adapter) }
}

const ADDR = "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01"

beforeEach(() => {
  mockNetworkName = "testnet"
  LinkedWalletStorage.resetForTests()
})

afterEach(() => {
  LinkedWalletStorage.resetForTests()
})

describe("LinkedWalletStorage singleton", () => {
  it("throws when first get() is called without an adapter", () => {
    expect(() => LinkedWalletStorage.get()).toThrow(/requires a storage adapter/)
  })

  it("returns the same instance across subsequent calls", () => {
    const adapter = new InMemoryStorage()
    const a = LinkedWalletStorage.get(adapter)
    const b = LinkedWalletStorage.get()
    expect(a).toBe(b)
  })
})

describe("LinkedWalletStorage.upsert (create path)", () => {
  it("creates a new record with the canonical id and persists it", async () => {
    const { adapter, storage } = fresh()
    const before = Date.now()
    const rec = await storage.upsert({
      provider: "rainbow",
      address: ADDR,
      accountLabel: "Salary Account",
      walletImageUrl: "https://example/rainbow.png",
    })

    expect(rec.id).toBe(`wallet:rainbow:${ADDR.toLowerCase()}`)
    expect(rec.provider).toBe("rainbow")
    expect(rec.address).toBe(ADDR) // checksum casing preserved
    expect(rec.accountLabel).toBe("Salary Account")
    expect(rec.walletImageUrl).toBe("https://example/rainbow.png")
    expect(rec.linkedAt).toBeGreaterThanOrEqual(before)

    const persisted = adapter.raw(LINKED_WALLETS_STORAGE_KEY)
    expect(persisted).toBeDefined()
    expect(JSON.parse(persisted!)).toHaveProperty("testnet")
  })

  it("rejects empty provider or address", async () => {
    const { storage } = fresh()
    await expect(storage.upsert({ provider: "", address: ADDR })).rejects.toThrow(
      /provider is required/,
    )
    await expect(storage.upsert({ provider: "rainbow", address: "" })).rejects.toThrow(
      /address is required/,
    )
  })
})

describe("LinkedWalletStorage.upsert (idempotent re-link)", () => {
  it("updates linkedAt; preserves accountLabel when caller passes null", async () => {
    const { storage } = fresh()
    const first = await storage.upsert({
      provider: "rainbow",
      address: ADDR,
      accountLabel: "Salary",
      linkedAt: 1000,
    })
    expect(first.accountLabel).toBe("Salary")

    const second = await storage.upsert({
      provider: "rainbow",
      address: ADDR,
      accountLabel: null,
      linkedAt: 2000,
    })
    expect(second.linkedAt).toBe(2000)
    expect(second.accountLabel).toBe("Salary") // preserved on null
  })

  it("preserves accountLabel when caller passes undefined", async () => {
    const { storage } = fresh()
    await storage.upsert({
      provider: "rainbow",
      address: ADDR,
      accountLabel: "Salary",
      linkedAt: 1000,
    })

    const second = await storage.upsert({
      provider: "rainbow",
      address: ADDR,
      // accountLabel omitted entirely
      linkedAt: 2000,
    })
    expect(second.accountLabel).toBe("Salary")
  })

  it("overwrites accountLabel when caller passes a non-null value", async () => {
    const { storage } = fresh()
    await storage.upsert({ provider: "rainbow", address: ADDR, accountLabel: "Salary" })
    const second = await storage.upsert({
      provider: "rainbow",
      address: ADDR,
      accountLabel: "Trading",
    })
    expect(second.accountLabel).toBe("Trading")
  })

  it("walletImageUrl follows the same null-preserves rule", async () => {
    const { storage } = fresh()
    await storage.upsert({
      provider: "rainbow",
      address: ADDR,
      walletImageUrl: "https://a/rainbow.png",
    })
    const second = await storage.upsert({
      provider: "rainbow",
      address: ADDR,
      walletImageUrl: null,
    })
    expect(second.walletImageUrl).toBe("https://a/rainbow.png")

    const third = await storage.upsert({
      provider: "rainbow",
      address: ADDR,
      walletImageUrl: "https://b/rainbow.png",
    })
    expect(third.walletImageUrl).toBe("https://b/rainbow.png")
  })

  it("does not create a duplicate row on re-link", async () => {
    const { storage } = fresh()
    await storage.upsert({ provider: "rainbow", address: ADDR })
    await storage.upsert({ provider: "rainbow", address: ADDR })
    const list = await storage.list()
    expect(list).toHaveLength(1)
  })

  it("treats the lowercased address as the dedup key (mixed-case preserved)", async () => {
    const { storage } = fresh()
    await storage.upsert({ provider: "rainbow", address: ADDR })
    await storage.upsert({ provider: "rainbow", address: ADDR.toLowerCase() })
    const list = await storage.list()
    expect(list).toHaveLength(1)
  })
})

describe("LinkedWalletStorage.upsert (provider scoping)", () => {
  it("same address from two providers produces two distinct rows", async () => {
    const { storage } = fresh()
    await storage.upsert({ provider: "rainbow", address: ADDR })
    await storage.upsert({ provider: "metamask", address: ADDR })
    const list = await storage.list()
    expect(list).toHaveLength(2)
    expect(list.map((r) => r.provider).sort()).toEqual(["metamask", "rainbow"])
  })

  it("lookup matches on (provider, addressLower)", async () => {
    const { storage } = fresh()
    await storage.upsert({ provider: "rainbow", address: ADDR })
    expect(await storage.lookup("rainbow", ADDR)).toBeDefined()
    expect(await storage.lookup("rainbow", ADDR.toLowerCase())).toBeDefined()
    expect(await storage.lookup("metamask", ADDR)).toBeUndefined()
  })
})

describe("LinkedWalletStorage.list / remove", () => {
  it("list sorts by linkedAt descending", async () => {
    const { storage } = fresh()
    await storage.upsert({ provider: "rainbow", address: ADDR, linkedAt: 1000 })
    await storage.upsert({
      provider: "metamask",
      address: "0x" + "1".repeat(40),
      linkedAt: 3000,
    })
    await storage.upsert({
      provider: "coinbase",
      address: "0x" + "2".repeat(40),
      linkedAt: 2000,
    })
    const list = await storage.list()
    expect(list.map((r) => r.provider)).toEqual(["metamask", "coinbase", "rainbow"])
  })

  it("remove drops only the matching (provider, address) pair", async () => {
    const { storage } = fresh()
    await storage.upsert({ provider: "rainbow", address: ADDR })
    await storage.upsert({ provider: "metamask", address: ADDR })
    await storage.remove("rainbow", ADDR)
    const list = await storage.list()
    expect(list).toHaveLength(1)
    expect(list[0].provider).toBe("metamask")
  })

  it("clear empties every network", async () => {
    const { storage } = fresh()
    await storage.upsert({ provider: "rainbow", address: ADDR })
    await storage.clear()
    const list = await storage.list()
    expect(list).toHaveLength(0)
  })
})

describe("LinkedWalletStorage hydration", () => {
  it("re-instantiating loads from the adapter", async () => {
    const { adapter, storage } = fresh()
    await storage.upsert({ provider: "rainbow", address: ADDR })

    LinkedWalletStorage.resetForTests()
    const fresh2 = LinkedWalletStorage.get(adapter)
    const list = await fresh2.list()
    expect(list).toHaveLength(1)
    expect(list[0].provider).toBe("rainbow")
  })

  it("corrupt JSON in storage starts fresh without throwing", async () => {
    const adapter = new InMemoryStorage()
    await adapter.setItem(LINKED_WALLETS_STORAGE_KEY, "{not json}")
    LinkedWalletStorage.resetForTests()
    const storage = LinkedWalletStorage.get(adapter)
    const list = await storage.list()
    expect(list).toHaveLength(0)
    // Subsequent writes should still work
    await storage.upsert({ provider: "rainbow", address: ADDR })
    expect((await storage.list())).toHaveLength(1)
  })
})

describe("LinkedWalletStorage per-network partitioning", () => {
  it("network switch shows a different list", async () => {
    const adapter = new InMemoryStorage()
    LinkedWalletStorage.resetForTests()
    const storage = LinkedWalletStorage.get(adapter)

    mockNetworkName = "testnet"
    await storage.upsert({ provider: "rainbow", address: ADDR })
    expect((await storage.list())).toHaveLength(1)

    mockNetworkName = "sandbox"
    expect((await storage.list())).toHaveLength(0)

    await storage.upsert({ provider: "metamask", address: ADDR })
    expect((await storage.list())).toHaveLength(1)

    mockNetworkName = "testnet"
    const back = await storage.list()
    expect(back).toHaveLength(1)
    expect(back[0].provider).toBe("rainbow")
  })
})

describe("LinkedWalletStorage.subscribe", () => {
  it("fires after upsert with the current snapshot", async () => {
    const { storage } = fresh()
    const seen: LinkedWalletRecord[][] = []
    const unsub = storage.subscribe((rs) => seen.push(rs))

    await storage.upsert({ provider: "rainbow", address: ADDR })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toHaveLength(1)
    expect(seen[0][0].provider).toBe("rainbow")

    unsub()
    await storage.upsert({ provider: "metamask", address: ADDR })
    expect(seen).toHaveLength(1) // no further callbacks after unsubscribe
  })

  it("fires after remove and clear", async () => {
    const { storage } = fresh()
    await storage.upsert({ provider: "rainbow", address: ADDR })

    const seen: number[] = []
    storage.subscribe((rs) => seen.push(rs.length))

    await storage.remove("rainbow", ADDR)
    expect(seen[seen.length - 1]).toBe(0)

    await storage.upsert({ provider: "metamask", address: ADDR })
    expect(seen[seen.length - 1]).toBe(1)

    await storage.clear()
    expect(seen[seen.length - 1]).toBe(0)
  })
})
