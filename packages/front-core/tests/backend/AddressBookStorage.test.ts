import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { IStorageAdapter } from "../../src/backend/storages/adapter"

let mockNetworkName = "testnet"
vi.mock("../../src/backend/storages/NetworkStorage", () => ({
  NetworkStorage: {
    get: vi.fn(() => ({
      getNetwork: vi.fn(async () => ({ name: mockNetworkName })),
    })),
  },
}))

import { AddressBookStorage } from "../../src/backend/storages/AddressBookStorage"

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
}

function fresh(): AddressBookStorage {
  AddressBookStorage.resetForTests()
  return AddressBookStorage.get(new InMemoryStorage())
}

beforeEach(() => {
  mockNetworkName = "testnet"
  AddressBookStorage.resetForTests()
})

afterEach(() => {
  AddressBookStorage.resetForTests()
})

describe("AddressBookStorage L1 wallet contacts", () => {
  it("allows the same hex string as separate L1 and L2 address identities", async () => {
    const storage = fresh()
    const address = "0x1111111111111111111111111111111111111111"

    await storage.addEntry({
      name: "Aztec-ish",
      address,
      addressKind: "aztec-l2",
    })
    await storage.addEntry({
      name: "Rainbow",
      address,
      addressKind: "ethereum-l1",
      l1Wallet: {
        provider: "rainbow",
        provenance: "saved-recipient",
      },
    })

    expect(await storage.getEntries()).toHaveLength(2)
  })

  it("upserts L1 wallet contacts by provider and address", async () => {
    const storage = fresh()
    const address = "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01"

    await storage.upsertL1WalletContact({
      name: "Rainbow",
      address,
      provider: "rainbow",
      walletName: "Rainbow",
      imageUrl: "https://example/rainbow-a.png",
      provenance: "saved-recipient",
      lastUsedAt: 100,
    })
    const updated = await storage.upsertL1WalletContact({
      name: "Rainbow",
      address: address.toLowerCase(),
      provider: "rainbow",
      walletName: "Rainbow",
      imageUrl: "https://example/rainbow-b.png",
      provenance: "deposit-attested",
      lastUsedAt: 200,
    })

    const entries = await storage.getEntries()
    expect(entries).toHaveLength(1)
    expect(updated.address).toBe(address.toLowerCase())
    expect(updated.addressKind).toBe("ethereum-l1")
    expect(updated.l1Wallet?.provenance).toBe("deposit-attested")
    expect(updated.l1Wallet?.lastUsedAt).toBe(200)
    expect(updated.avatar?.url).toBe("https://example/rainbow-b.png")
  })

  it("allows the same L1 address under different wallet providers", async () => {
    const storage = fresh()
    const address = "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01"

    await storage.upsertL1WalletContact({
      name: "Rainbow",
      address,
      provider: "rainbow",
      provenance: "deposit-attested",
    })
    await storage.upsertL1WalletContact({
      name: "MetaMask",
      address,
      provider: "metamask",
      provenance: "deposit-attested",
    })

    expect(await storage.getEntries()).toHaveLength(2)
  })

  it("does not merge provider-scoped contacts into providerless legacy L1 entries", async () => {
    const storage = fresh()
    const address = "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01"

    await storage.addEntry({
      name: "Legacy Wallet",
      address,
      addressKind: "ethereum-l1",
      l1Wallet: {
        provider: "",
        provenance: "saved-recipient",
      },
    })
    await storage.upsertL1WalletContact({
      name: "Rainbow",
      address,
      provider: "rainbow",
      provenance: "deposit-attested",
    })

    const entries = await storage.getEntries()
    expect(entries).toHaveLength(2)
    expect(entries.map((entry) => entry.l1Wallet?.provider)).toEqual(["", "rainbow"])
  })
})
