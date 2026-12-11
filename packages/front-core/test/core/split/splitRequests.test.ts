import { describe, expect, it } from "vitest"
import type { PaymentRequest } from "../../../src/engine/messaging/requests"
import { splitShareRows, splitWithRequestStates, type Split } from "../../../src/core/split"

const seed = new Uint8Array(16).fill(7)
const split: Split = {
  createdAt: 1_700_000_000_000,
  note: "Dinner",
  token: { address: "0x" + "11".repeat(32), decimals: 6, symbol: "USDC" },
  requester: { tag: "ana", address: "0x" + "22".repeat(32) },
  mineAtomic: 31_000_000n,
  shares: [
    { payer: { tag: "leo" }, amountAtomic: 31_000_000n, state: "owed" },
    { payer: { name: "Mia" }, amountAtomic: 31_000_000n, state: "paidOutside" },
    { payer: { open: true }, amountAtomic: 31_000_000n, state: "owed" },
  ],
  deposit: { address: "0x" + "33".repeat(20), deployment: "0x01020304" },
  cancelled: false,
}

describe("splitShareRows", () => {
  it("gives each share its own request, with the split's deposit address on an open place only", () => {
    const rows = splitShareRows(split, 2, seed, "net")
    expect(new Set(rows.map((r) => r.id)).size).toBe(3)
    expect(rows.map((r) => [r.kind, r.contactTag, r.sipaAddress, r.paidOutside])).toEqual([
      ["contact", "leo", undefined, undefined],
      ["link", "", undefined, true],
      ["link", "", split.deposit?.address, undefined],
    ])
    expect(rows.every((r) => r.split?.index === 2 && r.status === "pending")).toBe(true)
  })

  it("derives the same ids on every device", () => {
    expect(splitShareRows(split, 0, seed, "net").map((r) => r.id)).toEqual(
      splitShareRows(split, 0, seed, "net").map((r) => r.id),
    )
  })
})

describe("splitWithRequestStates", () => {
  const rows = splitShareRows(split, 0, seed, "net")
  const read = (statuses: PaymentRequest["status"][]): PaymentRequest[] =>
    rows.map(({ status: _status, ...r }, i) => ({ ...r, status: statuses[i] ?? "pending" }))

  it("is undefined while every share already reads as its request does", () => {
    expect(splitWithRequestStates(split, 0, read(["pending", "fulfilled", "pending"]))).toBe(
      undefined,
    )
  })

  it("marks a share paid once its request reads fulfilled, and owed again after a reorg", () => {
    const paid = splitWithRequestStates(split, 0, read(["fulfilled", "fulfilled", "pending"]))
    expect(paid?.shares.map((s) => s.state)).toEqual(["paid", "paidOutside", "owed"])
    const reorged = splitWithRequestStates(paid!, 0, read(["pending", "fulfilled", "pending"]))
    expect(reorged?.shares.map((s) => s.state)).toEqual(["owed", "paidOutside", "owed"])
  })

  it("keeps a share paid another way while its request reads unpaid, since nothing undoes a confirm", () => {
    const unseen = read(["fulfilled", "pending", "pending"]).map(
      ({ paidOutside: _paidOutside, ...r }) => r,
    )
    expect(splitWithRequestStates(split, 0, unseen)?.shares.map((s) => s.state)).toEqual([
      "paid",
      "paidOutside",
      "owed",
    ])
  })

  it("ignores another split's requests", () => {
    expect(splitWithRequestStates(split, 1, read(["fulfilled", "fulfilled", "fulfilled"]))).toBe(
      undefined,
    )
  })
})
