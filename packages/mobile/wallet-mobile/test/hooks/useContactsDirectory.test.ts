import { describe, expect, it, vi } from "vitest"

vi.mock("expo-router", () => ({
  useFocusEffect: vi.fn(),
}))

vi.mock("@obsidion/front-core", () => ({
  useAddressBook: vi.fn(),
  isZeroAddress: (value: string | undefined | null) => {
    if (!value) return false
    const hex = value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value
    return (hex.length === 40 || hex.length === 64) && /^0+$/.test(hex)
  },
}))

import {
  contactRowFromEntry,
  contactsToNativeJson,
  isPaymentContactEntry,
} from "../../src/hooks/useContactsDirectory"

describe("isPaymentContactEntry", () => {
  it("keeps legacy Aztec tag contacts in payment contact lists", () => {
    expect(
      isPaymentContactEntry({
        name: "Theo",
        address: "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12",
        tag: "theo",
      }),
    ).toBe(true)
  })

  it("keeps L1 wallet contacts in payment contact lists", () => {
    expect(
      isPaymentContactEntry({
        name: "Rainbow",
        address: "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01",
        addressKind: "ethereum-l1",
        l1Wallet: {
          provider: "rainbow",
          provenance: "deposit-attested",
        },
      }),
    ).toBe(true)
  })

  it("filters out a zero-address (mint) L1 contact", () => {
    expect(
      isPaymentContactEntry({
        name: "External Wallet",
        address: "0x0000000000000000000000000000000000000000",
        addressKind: "ethereum-l1",
        l1Wallet: {
          provider: "unknown",
          provenance: "deposit-attested",
        },
      }),
    ).toBe(false)
  })

  it("serializes L1 wallet contacts with address metadata for native routing", () => {
    const row = contactRowFromEntry({
      name: "Rainbow",
      address: "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01",
      addressKind: "ethereum-l1",
      l1Wallet: {
        provider: "rainbow",
        provenance: "deposit-attested",
      },
    })

    expect(row).toEqual({
      id: "l1:rainbow:0xabcdef0123456789abcdef0123456789abcdef01",
      name: "Rainbow",
      tag: "0xAbCd...eF01",
      address: "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01",
      addressKind: "ethereum-l1",
      provider: "rainbow",
      provenance: "deposit-attested",
    })

    expect(JSON.parse(contactsToNativeJson([row]))).toEqual([
      {
        id: "l1:rainbow:0xabcdef0123456789abcdef0123456789abcdef01",
        name: "Rainbow",
        tag: "0xAbCd...eF01",
        address: "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01",
        addressKind: "ethereum-l1",
        provider: "rainbow",
        provenance: "deposit-attested",
      },
    ])
  })

  it("same Ethereum address under two providers produces two distinct ContactRow IDs", () => {
    const ethAddr = "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01"
    const rainbowRow = contactRowFromEntry({
      name: "Rainbow",
      address: ethAddr,
      addressKind: "ethereum-l1",
      l1Wallet: { provider: "rainbow", provenance: "deposit-attested" },
    })
    const metamaskRow = contactRowFromEntry({
      name: "MetaMask",
      address: ethAddr,
      addressKind: "ethereum-l1",
      l1Wallet: { provider: "metamask", provenance: "deposit-attested" },
    })

    expect(rainbowRow.id).toBe("l1:rainbow:" + ethAddr.toLowerCase())
    expect(metamaskRow.id).toBe("l1:metamask:" + ethAddr.toLowerCase())
    expect(rainbowRow.id).not.toBe(metamaskRow.id)
  })

  it("L1 wallet contact missing provider falls back to 'unknown' in the ID", () => {
    const row = contactRowFromEntry({
      name: "Mystery",
      address: "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01",
      addressKind: "ethereum-l1",
    })
    expect(row.id).toBe("l1:unknown:0xabcdef0123456789abcdef0123456789abcdef01")
  })
})
