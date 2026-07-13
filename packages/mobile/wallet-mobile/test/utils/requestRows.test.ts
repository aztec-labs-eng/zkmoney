import { describe, expect, it } from "vitest"
import { formatUnits } from "viem"
import { decodeRequestInline } from "@obsidion/front-core"

import {
  buildRequestShareUrl,
  formatRequestDateLabel,
  transformPaymentRequests,
} from "../../src/utils/requestRows"
import type { PaymentRequest } from "../../src/utils/requestStorage"

const NOW = 1_800_000_000_000

function req(overrides: Partial<PaymentRequest>): PaymentRequest {
  return {
    id: "req-a",
    contactTag: "cyphergirl",
    amount: 50.25,
    asset: "BOLD",
    direction: "incoming",
    status: "pending",
    createdAt: NOW - 60_000,
    kind: "contact",
    ...overrides,
  }
}

describe("transformPaymentRequests", () => {
  it("maps a pending incoming contact request to a You-owe row with Decline/Send", () => {
    const [row] = transformPaymentRequests([req({})], { now: NOW })
    expect(row).toMatchObject({
      id: "req-a",
      counterparty: "@cyphergirl",
      amountFormatted: "-$50.25",
      kind: "incomingRequest",
      pending: true,
      phaseLabel: "You owe",
    })
    expect(row.actions).toEqual([
      { id: "decline", title: "Decline", style: "neutral" },
      { id: "send", title: "Send", style: "gradient" },
    ])
    expect(row.avatar?.type).toBe("contact")
  })

  it("maps a pending outgoing contact request to an Owes-you row with Cancel/Remind", () => {
    const [row] = transformPaymentRequests(
      [req({ direction: "outgoing", contactTag: "theo", amount: 250 })],
      { now: NOW },
    )
    expect(row).toMatchObject({
      counterparty: "@theo",
      amountFormatted: "+$250.00",
      kind: "outgoingRequest",
      phaseLabel: "Owes you",
    })
    expect(row.actions?.map((a) => a.id)).toEqual(["cancel", "remind"])
  })

  it("maps a pending outgoing link request to a Requested-via-link row with Cancel/Share", () => {
    const [row] = transformPaymentRequests(
      [req({ direction: "outgoing", kind: "link", contactTag: "", amount: 47.63 })],
      { now: NOW },
    )
    expect(row).toMatchObject({
      counterparty: "Requested via link",
      amountFormatted: "+$47.63",
      kind: "outgoingRequest",
      phaseLabel: "Pending",
    })
    expect(row.avatar).toEqual({ type: "linkGlyph" })
    expect(row.actions).toEqual([
      { id: "cancel", title: "Cancel", style: "neutral" },
      { id: "share", title: "Share", style: "gradient", icon: "share" },
    ])
  })

  it("labels an any-amount link row 'Any amount'", () => {
    const [row] = transformPaymentRequests(
      [req({ direction: "outgoing", kind: "link", contactTag: "", amount: 0, amountAtomic: "0" })],
      { now: NOW },
    )
    expect(row.amountFormatted).toBe("Any amount")
  })

  it("formats amounts >= 1000 without digit grouping", () => {
    const [row] = transformPaymentRequests(
      [req({ direction: "outgoing", contactTag: "theo", amount: 1250 })],
      { now: NOW },
    )
    expect(row.amountFormatted).toBe("+$1250.00")
  })

  it("drops non-pending and expired rows", () => {
    const rows = transformPaymentRequests(
      [
        req({ id: "r1", status: "fulfilled" }),
        req({ id: "r2", status: "declined" }),
        req({ id: "r3", status: "cancelled" }),
        req({ id: "r4", expiresAt: NOW - 1 }),
        req({ id: "r5" }),
      ],
      { now: NOW },
    )
    expect(rows.map((r) => r.id)).toEqual(["r5"])
  })
})

describe("buildRequestShareUrl", () => {
  it("re-mints a decodable /request# fragment from a stored link row", () => {
    const stored = req({
      id: "req-link",
      direction: "outgoing",
      kind: "link",
      contactTag: "",
      amount: 12.5,
      amountAtomic: "12500000",
      note: "Pizza dinner",
      expiresAt: NOW + 7 * 86_400_000,
      networkId: "0xrollup",
    })
    const url = buildRequestShareUrl(stored, "honktheg00se")
    expect(url).toMatch(/^https:\/\/paylink\.zk\.money\/request#/)
    const packet = decodeRequestInline(url!.split("#")[1])
    expect(packet.requestId).toBe("req-link")
    expect(packet.requesterTag).toBe("honktheg00se")
    expect(packet.amountAtomic).toBe(12500000n)
    expect(packet.note).toBe("Pizza dinner")
    expect(packet.networkId).toBe("0xrollup")
    // Legacy row (no stored decimals) → omitted, decoder treats as 6.
    expect(packet.tokenDecimals).toBeUndefined()
  })

  it("carries the stored tokenDecimals so a re-shared link stays self-describing", () => {
    const stored = req({
      id: "req-link-18",
      direction: "outgoing",
      kind: "link",
      contactTag: "",
      amount: 5,
      amountAtomic: "5000000000000000000",
      tokenDecimals: 18,
      networkId: "0xrollup",
    })
    const url = buildRequestShareUrl(stored, "honktheg00se")
    const packet = decodeRequestInline(url!.split("#")[1])
    expect(packet.tokenDecimals).toBe(18)
    expect(packet.amountAtomic).toBe(5_000_000_000_000_000_000n)
  })

  it("returns null when networkId is missing", () => {
    expect(buildRequestShareUrl(req({ kind: "link", networkId: undefined }), "x")).toBeNull()
  })
})

// The decode side of the link contract: PaymentLandingScreen scales a decoded
// packet by `formatUnits(amountAtomic, tokenDecimals ?? 6)`. Exercise that exact
// expression against real decoded packets — a modern 18-dp link at its stamped
// decimals, and a legacy link at 6 via the `?? 6` fallback. Both must recover $5.
describe("request-link decode → human amount", () => {
  function decodeLink(overrides: Partial<PaymentRequest>) {
    const stored = req({ kind: "link", contactTag: "", networkId: "0xrollup", ...overrides })
    return decodeRequestInline(buildRequestShareUrl(stored, "honktheg00se")!.split("#")[1])
  }

  it("decodes a modern 18-dp link at its stamped decimals", () => {
    const packet = decodeLink({
      id: "req-modern",
      amount: 5,
      amountAtomic: "5000000000000000000",
      tokenDecimals: 18,
    })
    expect(packet.tokenDecimals).toBe(18)
    expect(formatUnits(packet.amountAtomic, packet.tokenDecimals ?? 6)).toBe("5")
  })

  it("decodes a legacy link (no tokenDecimals) at 6-dp via the fallback", () => {
    const packet = decodeLink({
      id: "req-legacy",
      amount: 5,
      amountAtomic: "5000000",
      tokenDecimals: undefined,
    })
    expect(packet.tokenDecimals).toBeUndefined()
    expect(formatUnits(packet.amountAtomic, packet.tokenDecimals ?? 6)).toBe("5")
  })
})

describe("formatRequestDateLabel", () => {
  it("uses 'Today, HH:mm' for same-day timestamps", () => {
    expect(formatRequestDateLabel(NOW - 3_600_000, NOW)).toMatch(/^Today, \d{2}:\d{2}$/)
  })
  it("uses 'D MMM, HH:mm' otherwise", () => {
    expect(formatRequestDateLabel(NOW - 3 * 86_400_000, NOW)).toMatch(/^\d{1,2} \w{3}, \d{2}:\d{2}$/)
  })
})
