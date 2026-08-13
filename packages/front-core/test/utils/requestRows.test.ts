import { describe, expect, it } from "vitest"
import type { ContactRow } from "../../src/hooks/useContactsDirectory"
import type { PaymentRequest } from "../../src/core/storages/RequestStorage"
import type { Transaction } from "../../src/types/transactions"
import {
  buildPaidLinkRows,
  buildRequestRows,
  isRequestLinkedSipaDeposit,
  paidLinkFulfillmentHashes,
  payerForPaidLink,
  withoutPaidLinkReceives,
} from "../../src/utils/requestRows"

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

  it("falls back to createdAt when no SIPA time is known", () => {
    const [row] = buildPaidLinkRows(
      [req({ direction: "outgoing", kind: "link", status: "fulfilled", contactTag: "", amount: 0 })],
      new Map(),
    )
    expect(row.amount).toBe("Any amount")
    expect(row.timestampMs).toBe(NOW - 60_000)
  })

  it("carries the fulfillment tx hash when present", () => {
    const [row] = buildPaidLinkRows(
      [
        req({
          direction: "outgoing",
          kind: "link",
          status: "fulfilled",
          contactTag: "",
          fulfillmentTxHash: "0xAbC",
        }),
      ],
      new Map(),
    )
    expect(row.fulfillmentTxHash).toBe("0xAbC")
  })
})

const TX = "0x" + "ab".repeat(32)
const OTHER = "0x" + "cd".repeat(32)
const L2 = "0x" + "11".repeat(32)

const alice: ContactRow = {
  id: "alice",
  name: "Alice",
  tag: "alice",
  address: L2,
  addressKind: "aztec-l2",
}

function directory(rows: ContactRow[]) {
  return {
    contacts: rows,
    lookup: (idOrTag: string) => rows.find((c) => c.id === idOrTag || c.tag === idOrTag),
  }
}

function receive(from: string, hash = TX): Transaction {
  return {
    action: "receive",
    status: "success",
    timestamp: NOW,
    txHash: hash,
    from,
    senderL2Address: L2,
    token: {
      address: "0x" + "aa".repeat(32),
      name: "BOLD",
      symbol: "BOLD",
      decimals: 18,
      logo: "",
      amount: 50.25,
      price: 1,
    },
  }
}

describe("paidLinkFulfillmentHashes", () => {
  it("collects lowercase hashes for fulfilled outgoing links only", () => {
    const hashes = paidLinkFulfillmentHashes([
      req({
        id: "paid",
        direction: "outgoing",
        kind: "link",
        status: "fulfilled",
        contactTag: "",
        fulfillmentTxHash: TX.toUpperCase(),
      }),
      req({ id: "pending", direction: "outgoing", kind: "link", contactTag: "", fulfillmentTxHash: OTHER }),
      req({ id: "contact", direction: "outgoing", status: "fulfilled", fulfillmentTxHash: OTHER }),
      req({ id: "no-hash", direction: "outgoing", kind: "link", status: "fulfilled", contactTag: "" }),
    ])
    expect([...hashes]).toEqual([TX])
  })
})

describe("withoutPaidLinkReceives", () => {
  it("drops receives whose hash fulfills a paid link and keeps everything else", () => {
    const send: Transaction = { ...receive("bob", OTHER), action: "send" }
    const kept = withoutPaidLinkReceives(
      [receive("alice"), receive("bob", OTHER), send],
      new Set([TX]),
    )
    expect(kept.map((tx) => tx.txHash)).toEqual([OTHER, OTHER])
    expect(kept.map((tx) => tx.action)).toEqual(["receive", "send"])
  })

  it("is a no-op when no paid-link hashes exist", () => {
    const txs = [receive("alice")]
    expect(withoutPaidLinkReceives(txs, new Set())).toEqual(txs)
  })
})

describe("payerForPaidLink", () => {
  const paid = req({
    direction: "outgoing",
    kind: "link",
    status: "fulfilled",
    contactTag: "",
    fulfillmentTxHash: TX,
  })

  it("resolves a saved contact name from the matching receive", () => {
    expect(payerForPaidLink(paid, [receive("alice")], directory([alice]))).toEqual({
      displayName: "Alice",
      contact: alice,
    })
  })

  it("falls back to @tag when the sender is unsaved", () => {
    expect(payerForPaidLink(paid, [receive("bob")], directory([]))).toEqual({
      displayName: "@bob",
      contact: undefined,
    })
  })

  it("returns undefined when the receive has not landed (SIPA / in-flight)", () => {
    expect(payerForPaidLink(paid, [], directory([]))).toBeUndefined()
    expect(payerForPaidLink({ fulfillmentTxHash: undefined }, [receive("alice")], directory([]))).toBeUndefined()
  })
})

describe("isRequestLinkedSipaDeposit", () => {
  it("matches SIPA address case-insensitively", () => {
    expect(isRequestLinkedSipaDeposit({ sipaAddress: "0xAbC" }, [{ sipaAddress: "0xabc" }])).toBe(true)
    expect(isRequestLinkedSipaDeposit({ sipaAddress: "0xdead" }, [{ sipaAddress: "0xabc" }])).toBe(false)
    expect(isRequestLinkedSipaDeposit({ sipaAddress: "0xabc" }, [])).toBe(false)
  })
})
