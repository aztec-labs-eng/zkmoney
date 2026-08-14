import { describe, expect, it } from "vitest"
import type { PaymentRequest } from "../../src/core/storages/RequestStorage"
import { buildPaidLinkRows, buildRequestRows, paidLinkRequests } from "../../src/utils/requestRows"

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

describe("buildRequestRows", () => {
  it("maps a pending incoming contact request to a You-owe row", () => {
    const [row] = buildRequestRows([req({})], NOW)
    expect(row).toMatchObject({
      id: "req-a",
      kind: "incoming",
      counterparty: "@cyphergirl",
      contactTag: "cyphergirl",
      statusLabel: "You owe",
      amount: "-$50.25",
      amountValue: 50.25,
      direction: "out",
    })
  })

  it("maps a pending outgoing contact request to an Owes-you row", () => {
    const [row] = buildRequestRows(
      [req({ direction: "outgoing", contactTag: "theo", amount: 250 })],
      NOW,
    )
    expect(row).toMatchObject({
      kind: "outgoingContact",
      counterparty: "@theo",
      statusLabel: "Owes you",
      amount: "+$250.00",
      direction: "in",
    })
  })

  it("maps a pending outgoing link request to a Requested-via-link row", () => {
    const [row] = buildRequestRows(
      [req({ direction: "outgoing", kind: "link", contactTag: "", amount: 47.63 })],
      NOW,
    )
    expect(row).toMatchObject({
      kind: "outgoingLink",
      counterparty: "Requested via link",
      statusLabel: "Pending",
      amount: "+$47.63",
    })
    expect(row.contactTag).toBeUndefined()
  })

  it("labels a zero-amount link row 'Any amount'", () => {
    const [row] = buildRequestRows(
      [req({ direction: "outgoing", kind: "link", contactTag: "", amount: 0, amountAtomic: "0" })],
      NOW,
    )
    expect(row.amount).toBe("Any amount")
  })

  it("admits only pending, non-expired requests", () => {
    const rows = buildRequestRows(
      [
        req({ id: "ok" }),
        req({ id: "declined", status: "declined" }),
        req({ id: "fulfilled", status: "fulfilled" }),
        req({ id: "cancelled", status: "cancelled" }),
        req({ id: "expired", expiresAt: NOW - 1 }),
        req({ id: "not-yet-expired", expiresAt: NOW + 60_000 }),
      ],
      NOW,
    )
    expect(rows.map((r) => r.id)).toEqual(["ok", "not-yet-expired"])
  })
})

describe("buildPaidLinkRows", () => {
  it("projects fulfilled outgoing links and prefers the SIPA settlement time", () => {
    const sipa = "0xabc"
    const [row] = buildPaidLinkRows(
      [
        req({
          id: "paid",
          direction: "outgoing",
          kind: "link",
          status: "fulfilled",
          contactTag: "",
          sipaAddress: sipa,
        }),
        req({ id: "pending-link", direction: "outgoing", kind: "link", contactTag: "" }),
        req({ id: "contact-paid", direction: "outgoing", status: "fulfilled" }),
      ],
      new Map([[sipa, NOW + 5_000]]),
    )
    expect(row).toMatchObject({
      id: "paid",
      counterparty: "Requested via link",
      amount: "+$50.25",
      timestampMs: NOW + 5_000,
    })
  })

  it("labels a zero-amount link 'Any amount'", () => {
    const sipa = "0xabc"
    const [row] = buildPaidLinkRows(
      [
        req({
          direction: "outgoing",
          kind: "link",
          status: "fulfilled",
          contactTag: "",
          amount: 0,
          sipaAddress: sipa,
        }),
      ],
      new Map([[sipa, NOW]]),
    )
    expect(row.amount).toBe("Any amount")
  })

  // The paying deposit's own row is hidden in favour of this one, so a row without a matching
  // deposit would double-count a link settled over L2 — and hide nothing in exchange.
  it("emits nothing for a fulfilled link no SIPA deposit paid", () => {
    const rows = buildPaidLinkRows(
      [
        req({ direction: "outgoing", kind: "link", status: "fulfilled", contactTag: "" }),
        req({
          direction: "outgoing",
          kind: "link",
          status: "fulfilled",
          contactTag: "",
          sipaAddress: "0xabc",
        }),
      ],
      new Map(),
    )
    expect(rows).toEqual([])
  })

  it("paidLinkRequests returns exactly the rows buildPaidLinkRows renders", () => {
    const sipa = "0xabc"
    const requests = [
      req({
        id: "paid",
        direction: "outgoing",
        kind: "link",
        status: "fulfilled",
        sipaAddress: sipa,
      }),
      req({ id: "pending", direction: "outgoing", kind: "link", sipaAddress: "0xdef" }),
    ]
    const times = new Map([
      [sipa, NOW],
      ["0xdef", NOW],
    ])
    expect(paidLinkRequests(requests, times).map((r) => r.id)).toEqual(
      buildPaidLinkRows(requests, times).map((r) => r.id),
    )
  })
})
