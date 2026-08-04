import { describe, expect, it } from "vitest"
import type { PaymentRequest } from "../../src/core/storages/RequestStorage"
import { buildRequestRows } from "../../src/utils/requestRows"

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
