import { describe, expect, it } from "vitest"
import { formatUnits } from "viem"
import { buildRequestShareUrl, decodeRequestInline } from "@obsidion/front-core"

import { formatRequestDateLabel, isPaidLinkFeedRow, transformPaymentRequests } from "../../src/utils/requestRows"
import type { PaymentRequest } from "../../src/utils/requestStorage"

const NOW = 1_800_000_000_000
const FIELD_ID = `0x${"0a".repeat(32)}`
const TOKEN_ADDRESS = `0x${"1b".repeat(32)}`
const REQUESTER_ADDRESS = `0x${"2c".repeat(32)}`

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

  it("drops non-pending and expired rows except fulfilled outgoing links", () => {
    const rows = transformPaymentRequests(
      [
        req({ id: "r1", status: "fulfilled" }),
        req({ id: "r2", status: "declined" }),
        req({ id: "r3", status: "cancelled" }),
        req({ id: "r4", expiresAt: NOW - 1 }),
        req({ id: "r5" }),
        req({
          id: "paid-link",
          direction: "outgoing",
          kind: "link",
          contactTag: "",
          status: "fulfilled",
          fulfillmentTxHash: "0xpay",
        }),
      ],
      { now: NOW },
    )
    expect(rows.map((r) => r.id)).toEqual(["r5", "paid-link"])
  })

  it("projects a fulfilled outgoing link as a Paid row without actions", () => {
    const [row] = transformPaymentRequests(
      [
        req({
          id: "paid",
          direction: "outgoing",
          kind: "link",
          contactTag: "",
          status: "fulfilled",
          amount: 25,
          fulfillmentTxHash: "0xpay",
        }),
      ],
      { now: NOW },
    )
    expect(row).toMatchObject({
      id: "paid",
      counterparty: "Requested via link",
      amountFormatted: "+$25.00",
      kind: "outgoingRequest",
      pending: false,
      phaseLabel: "Paid",
      txHash: "0xpay",
    })
    expect(row.avatar).toEqual({ type: "linkGlyph" })
    expect(row.actions).toBeUndefined()
    expect(isPaidLinkFeedRow(row)).toBe(true)
  })
})

describe("buildRequestShareUrl", () => {
  function linkRow(overrides: Partial<PaymentRequest>): PaymentRequest {
    return req({
      id: FIELD_ID,
      direction: "outgoing",
      kind: "link",
      contactTag: "",
      tokenAddress: TOKEN_ADDRESS,
      networkId: "0xrollup",
      ...overrides,
    })
  }

  it("re-mints a decodable /request# fragment from a stored link row", () => {
    const stored = linkRow({
      amount: 12.5,
      amountAtomic: "12500000",
      note: "Pizza dinner",
      expiresAt: NOW + 7 * 86_400_000,
      requesterAddress: REQUESTER_ADDRESS,
    })
    const url = buildRequestShareUrl(stored, "honktheg00se", "https://paylink.zk.money")
    expect(url).toMatch(/^https:\/\/paylink\.zk\.money\/request#/)
    const packet = decodeRequestInline(url!.split("#")[1])
    expect(packet.requestId).toBe(FIELD_ID)
    expect(packet.requesterTag).toBe("honktheg00se")
    expect(packet.tokenAddress).toBe(TOKEN_ADDRESS)
    expect(packet.requesterAddress).toBe(REQUESTER_ADDRESS)
    expect(packet.amountAtomic).toBe(12500000n)
    expect(packet.note).toBe("Pizza dinner")
    expect(packet.networkId).toBe("0xrollup")
    // Row without stored decimals → omitted, decoder treats as 6.
    expect(packet.tokenDecimals).toBeUndefined()
  })

  it("prefers the mint-time requesterTag over the current tag (tag-rename drift)", () => {
    const url = buildRequestShareUrl(
      linkRow({ requesterTag: "original" }),
      "renamed",
      "https://paylink.zk.money",
    )
    const packet = decodeRequestInline(url!.split("#")[1])
    expect(packet.requesterTag).toBe("original")
  })

  it("carries the stored tokenDecimals so a re-shared link stays self-describing", () => {
    const stored = linkRow({
      amount: 5,
      amountAtomic: "5000000000000000000",
      tokenDecimals: 18,
    })
    const url = buildRequestShareUrl(stored, "honktheg00se", "https://paylink.zk.money")
    const packet = decodeRequestInline(url!.split("#")[1])
    expect(packet.tokenDecimals).toBe(18)
    expect(packet.amountAtomic).toBe(5_000_000_000_000_000_000n)
  })

  it("returns null when networkId or tokenAddress is missing", () => {
    expect(
      buildRequestShareUrl(linkRow({ networkId: undefined }), "x", "https://paylink.zk.money"),
    ).toBeNull()
    expect(
      buildRequestShareUrl(linkRow({ tokenAddress: undefined }), "x", "https://paylink.zk.money"),
    ).toBeNull()
  })

  it("returns null for a legacy row whose id the v3 encoder can't represent", () => {
    expect(
      buildRequestShareUrl(linkRow({ id: "req-legacy-abc" }), "x", "https://paylink.zk.money"),
    ).toBeNull()
  })
})

// The decode side of the link contract: PaymentLandingScreen scales a decoded
// packet by `formatUnits(amountAtomic, tokenDecimals ?? 6)`. Exercise that exact
// expression against real decoded packets — a modern 18-dp link at its stamped
// decimals, and a legacy link at 6 via the `?? 6` fallback. Both must recover $5.
describe("request-link decode → human amount", () => {
  function decodeLink(overrides: Partial<PaymentRequest>) {
    const stored = req({
      id: FIELD_ID,
      kind: "link",
      contactTag: "",
      tokenAddress: TOKEN_ADDRESS,
      networkId: "0xrollup",
      ...overrides,
    })
    return decodeRequestInline(
      buildRequestShareUrl(stored, "honktheg00se", "https://paylink.zk.money")!.split("#")[1],
    )
  }

  it("decodes a modern 18-dp link at its stamped decimals", () => {
    const packet = decodeLink({
      amount: 5,
      amountAtomic: "5000000000000000000",
      tokenDecimals: 18,
    })
    expect(packet.tokenDecimals).toBe(18)
    expect(formatUnits(packet.amountAtomic, packet.tokenDecimals ?? 6)).toBe("5")
  })

  it("decodes a no-decimals link at 6-dp via the fallback", () => {
    const packet = decodeLink({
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
    expect(formatRequestDateLabel(NOW - 3 * 86_400_000, NOW)).toMatch(
      /^\d{1,2} \w{3}, \d{2}:\d{2}$/,
    )
  })
})
