import { beforeEach, describe, expect, it, vi } from "vitest"

const mockUpsertL1WalletContact = vi.fn()
const mockInitialize = vi.fn()

vi.mock("@obsidion/front-core", () => ({
  ContactStorage: {
    get: vi.fn(() => ({
      initialize: mockInitialize,
      upsertL1WalletContact: mockUpsertL1WalletContact,
    })),
  },
  isZeroAddress: (value: string | undefined | null) => {
    if (!value) return false
    const hex = value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value
    return (hex.length === 40 || hex.length === 64) && /^0+$/.test(hex)
  },
}))

vi.mock("viem", () => ({
  isAddress: (address: string) => /^0x[a-fA-F0-9]{40}$/.test(address),
}))

vi.mock("../../../src/platform/adapters", () => ({
  asyncStorageAdapter: {},
}))

import { upsertDepositL1WalletContact } from "../../../src/platform/bridge/l1WalletContacts"

describe("upsertDepositL1WalletContact", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockInitialize.mockResolvedValue(undefined)
    mockUpsertL1WalletContact.mockResolvedValue(undefined)
  })

  it("saves a deposit-attested L1 wallet contact with wallet metadata and avatar", async () => {
    await upsertDepositL1WalletContact({
      address: "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01",
      walletId: "1ae92b26df02f0abca6304df07debccd18262fdf5fe82daa81593582dac9a369",
      walletName: "Rainbow",
      walletImageUrl: "https://example/rainbow.png",
      lastUsedAt: 1234,
    })

    expect(mockInitialize).toHaveBeenCalled()
    expect(mockUpsertL1WalletContact).toHaveBeenCalledWith({
      name: "Rainbow",
      address: "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01",
      provider: "rainbow",
      walletId: "1ae92b26df02f0abca6304df07debccd18262fdf5fe82daa81593582dac9a369",
      walletName: "Rainbow",
      imageUrl: "https://example/rainbow.png",
      provenance: "deposit-attested",
      avatar: {
        type: "image",
        url: "https://example/rainbow.png",
      },
      lastUsedAt: 1234,
    })
  })

  it("strips the emoji from Rainbow's WalletConnect peer name", async () => {
    await upsertDepositL1WalletContact({
      address: "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01",
      walletName: "🌈 Rainbow",
      lastUsedAt: 1234,
    })

    expect(mockUpsertL1WalletContact).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Rainbow", walletName: "Rainbow", provider: "rainbow" }),
    )
  })

  it("ignores unknown or placeholder addresses", async () => {
    await upsertDepositL1WalletContact({
      address: "unknown",
      walletName: "Rainbow",
    })

    expect(mockUpsertL1WalletContact).not.toHaveBeenCalled()
  })

  it("does not persist a contact for a mint (zero-address funder)", async () => {
    await upsertDepositL1WalletContact({
      address: "0x0000000000000000000000000000000000000000",
    })

    expect(mockUpsertL1WalletContact).not.toHaveBeenCalled()
  })
})
