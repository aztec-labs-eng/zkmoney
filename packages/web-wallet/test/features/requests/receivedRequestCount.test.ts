import { describe, expect, it } from "vitest"
import type { ContactRow, PaymentRequest } from "@obsidion/front-core"
import { selectReceivedRequestCount } from "../../../src/features/requests/receivedRequestCount"

const NOW = Date.UTC(2026, 10, 20, 12)
const contact = (tag: string, autoAdded = false): ContactRow => ({
  id: tag,
  name: tag,
  tag,
  address: `0x${"a".repeat(64)}`,
  addressKind: "aztec-l2",
  autoAdded,
})
const request = (id: string, fields: Partial<PaymentRequest> = {}): PaymentRequest =>
  ({
    id,
    kind: "contact",
    contactTag: "mina",
    amount: 5,
    asset: "USD",
    direction: "incoming",
    status: "pending",
    createdAt: NOW - 1000,
    ...fields,
  } as PaymentRequest)
const contacts = [contact("mina"), contact("paul", true)]
const count = (
  requests: PaymentRequest[],
  over: Partial<Parameters<typeof selectReceivedRequestCount>[1]> = {},
) =>
  selectReceivedRequestCount(requests, {
    contacts,
    contactsCurrent: true,
    nonContactsListed: true,
    now: NOW,
    ...over,
  })

describe("selectReceivedRequestCount", () => {
  it("counts open received requests from contacts and from everyone else", () => {
    expect(count([request("a"), request("b", { contactTag: "stranger" })])).toBe(2)
  })

  it("leaves out sent, paid, declined, expired and unlisted requests", () => {
    expect(
      count([
        request("sent", { direction: "outgoing" }),
        request("paid", { status: "fulfilled" }),
        request("declined", { status: "declined" }),
        request("expired", { expiresAt: NOW - 1 }),
        request("unlisted", { unlisted: true }),
      ]),
    ).toBe(0)
  })

  it("counts a sender added from a transfer as outside the contacts", () => {
    expect(count([request("a", { contactTag: "paul" })], { nonContactsListed: false })).toBe(0)
    expect(count([request("a", { contactTag: "paul" })])).toBe(1)
  })

  it("counts nothing before the contact book is read", () => {
    expect(
      count([request("a"), request("b", { contactTag: "stranger" })], { contactsCurrent: false }),
    ).toBe(0)
  })
})
