import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  ContactStorage,
  upsertDepositL1WalletContact,
  upsertSavedL1WalletContact,
  type IStorageAdapter,
} from "../../src/index.js"

class InMemoryStorage implements IStorageAdapter {
  private store = new Map<string, string>()

  async getItem(key: string): Promise<string | null> {
    return this.store.get(key) ?? null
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

const ADDR = "0xabcdef0123456789abcdef0123456789abcdef01"
const ZERO = "0x0000000000000000000000000000000000000000"

beforeEach(() => {
  ContactStorage.resetForTests()
  ContactStorage.get(new InMemoryStorage())
})

describe("upsertDepositL1WalletContact", () => {
  it("writes a deposit-attested row with session wallet metadata", async () => {
    await upsertDepositL1WalletContact({
      address: ADDR,
      walletName: "MetaMask",
      walletImageUrl: "https://example/mm.png",
      walletProvider: "metamask",
      walletId: "mm-id",
      lastUsedAt: 1234,
    })

    const [entry] = await ContactStorage.get().getEntries()
    expect(entry).toMatchObject({
      name: "MetaMask",
      address: ADDR,
      addressKind: "ethereum-l1",
      avatar: { type: "image", url: "https://example/mm.png" },
      l1Wallet: {
        provider: "metamask",
        walletId: "mm-id",
        walletName: "MetaMask",
        imageUrl: "https://example/mm.png",
        provenance: "deposit-attested",
        lastUsedAt: 1234,
      },
    })
  })

  it("defaults an unlabeled funder to External Wallet / unknown", async () => {
    await upsertDepositL1WalletContact({ address: ADDR })

    const [entry] = await ContactStorage.get().getEntries()
    expect(entry).toMatchObject({
      name: "External Wallet",
      l1Wallet: { provider: "unknown", provenance: "deposit-attested" },
      avatar: undefined,
    })
  })

  it("ignores unknown or placeholder addresses", async () => {
    await upsertDepositL1WalletContact({ address: "unknown" })
    expect(await ContactStorage.get().getEntries()).toEqual([])
  })

  it("does not persist a contact for a mint (zero-address funder)", async () => {
    await upsertDepositL1WalletContact({ address: ZERO })
    expect(await ContactStorage.get().getEntries()).toEqual([])
  })

  it("swallows storage errors", async () => {
    ContactStorage.resetForTests()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    await expect(upsertDepositL1WalletContact({ address: ADDR })).resolves.toBeUndefined()
    warn.mockRestore()
  })
})

describe("upsertSavedL1WalletContact", () => {
  it("writes a saved-recipient row with a user label", async () => {
    await upsertSavedL1WalletContact({ address: ADDR, name: "Cold wallet", lastUsedAt: 9 })

    const [entry] = await ContactStorage.get().getEntries()
    expect(entry).toMatchObject({
      name: "Cold wallet",
      address: ADDR,
      l1Wallet: {
        provider: "manual",
        walletName: "Cold wallet",
        provenance: "saved-recipient",
        userLabeled: true,
        lastUsedAt: 9,
      },
    })
  })

  it("defaults a nameless recipient to External Wallet without userLabeled", async () => {
    await upsertSavedL1WalletContact({ address: ADDR, lastUsedAt: 1 })

    const [entry] = await ContactStorage.get().getEntries()
    expect(entry).toMatchObject({
      name: "External Wallet",
      l1Wallet: {
        provider: "manual",
        provenance: "saved-recipient",
        userLabeled: undefined,
      },
    })
  })

  it("skips the zero address", async () => {
    await upsertSavedL1WalletContact({ address: ZERO, name: "Faucet" })
    expect(await ContactStorage.get().getEntries()).toEqual([])
  })
})
