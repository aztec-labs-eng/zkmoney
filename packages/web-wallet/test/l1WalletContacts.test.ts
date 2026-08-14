import { beforeEach, describe, expect, it, vi } from "vitest"

const mockUpsertL1WalletContact = vi.fn()
const mockUpdateL1WalletContact = vi.fn()
const mockInitialize = vi.fn()

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  ContactStorage: {
    get: vi.fn(() => ({
      initialize: mockInitialize,
      upsertL1WalletContact: mockUpsertL1WalletContact,
      updateL1WalletContact: mockUpdateL1WalletContact,
    })),
  },
}))

import {
  upsertDepositL1WalletContact,
  upsertSavedL1WalletContact,
  renameL1WalletContact,
} from "../src/features/contacts/l1WalletContacts"

const ADDR = "0x1111111111111111111111111111111111111111"
const ZERO = "0x0000000000000000000000000000000000000000"

describe("upsertDepositL1WalletContact", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockInitialize.mockResolvedValue(undefined)
    mockUpsertL1WalletContact.mockResolvedValue(undefined)
  })

  it("writes a deposit-attested row with session wallet metadata", async () => {
    await upsertDepositL1WalletContact({
      address: ADDR,
      walletName: "MetaMask",
      walletImageUrl: "https://example/mm.png",
      walletProvider: "metamask",
      lastUsedAt: 1234,
    })

    expect(mockInitialize).toHaveBeenCalled()
    expect(mockUpsertL1WalletContact).toHaveBeenCalledWith({
      name: "MetaMask",
      address: ADDR,
      provider: "metamask",
      walletName: "MetaMask",
      imageUrl: "https://example/mm.png",
      provenance: "deposit-attested",
      avatar: { type: "image", url: "https://example/mm.png" },
      lastUsedAt: 1234,
    })
  })

  it("defaults an unlabeled funder to External Wallet / unknown", async () => {
    await upsertDepositL1WalletContact({ address: ADDR })

    expect(mockUpsertL1WalletContact).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "External Wallet",
        provider: "unknown",
        provenance: "deposit-attested",
        avatar: undefined,
      }),
    )
  })

  it("ignores unknown or placeholder addresses", async () => {
    await upsertDepositL1WalletContact({ address: "unknown" })
    expect(mockUpsertL1WalletContact).not.toHaveBeenCalled()
  })

  it("does not persist a contact for a mint (zero-address funder)", async () => {
    await upsertDepositL1WalletContact({ address: ZERO })
    expect(mockUpsertL1WalletContact).not.toHaveBeenCalled()
  })
})

describe("upsertSavedL1WalletContact", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockInitialize.mockResolvedValue(undefined)
    mockUpsertL1WalletContact.mockResolvedValue(undefined)
  })

  it("writes a saved-recipient row with a user label", async () => {
    await upsertSavedL1WalletContact({ address: ADDR, name: "Cold wallet", lastUsedAt: 9 })

    expect(mockUpsertL1WalletContact).toHaveBeenCalledWith({
      name: "Cold wallet",
      address: ADDR,
      provider: "manual",
      walletName: "Cold wallet",
      provenance: "saved-recipient",
      userLabeled: true,
      lastUsedAt: 9,
    })
  })

  it("defaults a nameless recipient to External Wallet without userLabeled", async () => {
    await upsertSavedL1WalletContact({ address: ADDR })

    expect(mockUpsertL1WalletContact).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "External Wallet",
        provider: "manual",
        provenance: "saved-recipient",
        userLabeled: undefined,
      }),
    )
  })

  it("skips the zero address", async () => {
    await upsertSavedL1WalletContact({ address: ZERO, name: "Faucet" })
    expect(mockUpsertL1WalletContact).not.toHaveBeenCalled()
  })
})

describe("renameL1WalletContact", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockInitialize.mockResolvedValue(undefined)
    mockUpdateL1WalletContact.mockResolvedValue({ name: "Cold wallet" })
  })

  it("rewrites the label in place without changing the address", async () => {
    await renameL1WalletContact({
      address: ADDR,
      provider: "unknown",
      name: "Cold wallet",
    })

    expect(mockUpdateL1WalletContact).toHaveBeenCalledWith({
      originalAddress: ADDR,
      provider: "unknown",
      address: ADDR,
      name: "Cold wallet",
    })
  })

  it("passes an empty name through so storage can revert to External Wallet", async () => {
    await renameL1WalletContact({ address: ADDR, provider: "manual", name: "  " })
    expect(mockUpdateL1WalletContact).toHaveBeenCalledWith(
      expect.objectContaining({ name: "  ", address: ADDR }),
    )
  })

  it("throws for a mint (zero-address) instead of writing", async () => {
    await expect(
      renameL1WalletContact({ address: ZERO, provider: "unknown", name: "Faucet" }),
    ).rejects.toThrow("Invalid address")
    expect(mockUpdateL1WalletContact).not.toHaveBeenCalled()
  })
})
