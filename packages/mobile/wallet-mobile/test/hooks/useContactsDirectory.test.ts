import { describe, expect, it, vi } from "vitest"

vi.mock("expo-router", () => ({
  useFocusEffect: vi.fn(),
}))

vi.mock("@obsidion/front-core", () => ({
  useContactsDirectory: vi.fn(),
  isPaymentContactEntry: vi.fn(),
  contactRowFromEntry: vi.fn(),
}))

import { contactsToNativeJson, type ContactRow } from "../../src/hooks/useContactsDirectory"

describe("contactsToNativeJson", () => {
  it("serializes L1 rows with the raw address tag and L2 rows with the @tag.zk.money handle", () => {
    const rows: ContactRow[] = [
      {
        id: "l1:rainbow:0xabcdef0123456789abcdef0123456789abcdef01",
        name: "Rainbow",
        tag: "0xAbCd...eF01",
        address: "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01",
        addressKind: "ethereum-l1",
        provider: "rainbow",
        provenance: "deposit-attested",
      },
      {
        id: "theo",
        name: "Theo",
        tag: "theo",
        address: "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12",
        addressKind: "aztec-l2",
      },
    ]

    expect(JSON.parse(contactsToNativeJson(rows))).toEqual([
      {
        id: "l1:rainbow:0xabcdef0123456789abcdef0123456789abcdef01",
        name: "Rainbow",
        tag: "0xAbCd...eF01",
        address: "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01",
        addressKind: "ethereum-l1",
        provider: "rainbow",
        provenance: "deposit-attested",
      },
      {
        id: "theo",
        name: "Theo",
        tag: "@theo.zk.money",
        address: "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12",
        addressKind: "aztec-l2",
      },
    ])
  })
})
