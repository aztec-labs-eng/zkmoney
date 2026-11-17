// @vitest-environment node
/** The account's requests as the app's lists show them: each in its state, split by direction. */
import { describe, expect, it } from "vitest"
import { selectRequestLists, type RequestState } from "../../src/engine/activityFeed"
import { resolveRequests, type StoredRequest } from "../../src/engine/requests"
import type { Transaction } from "../../src/types/transactions"
import { ada, E18, HOUR, NOW, request, tx } from "./feedFixtures"

const stored = (over: Partial<StoredRequest>): StoredRequest =>
  ({ ...request(), direction: "outgoing", ...over } as StoredRequest)

const paying = (requestId: string) =>
  tx({
    action: "receive",
    txHash: `0x${requestId}`,
    requestId,
    from: "ada",
    senderL2Address: "0xada",
    amountAtomic: 10n * E18,
  })

const read = { rows: [ada], hydrated: true, failed: false }

/** The lists over `rows` stored, paid by `payments`, as the chain and the clock have them. */
const lists = (rows: StoredRequest[], payments: Transaction[] = [], contacts = read) =>
  selectRequestLists(
    { records: resolveRequests(rows, { rows: payments, deposits: [] }), loaded: true },
    contacts,
    payments,
    NOW,
  )

describe("selectRequestLists", () => {
  it.each<[string, Partial<StoredRequest>, boolean, RequestState]>([
    ["unpaid", {}, false, "pending"],
    ["paid by a receive carrying its id", {}, true, "fulfilled"],
    ["declined", { status: "declined" }, false, "declined"],
    ["cancelled", { status: "cancelled" }, false, "cancelled"],
    ["unpaid past its expiry", { expiresAt: NOW - 1 }, false, "expired"],
    ["paid past its expiry", { expiresAt: NOW - 1 }, true, "fulfilled"],
    ["cancelled past its expiry", { status: "cancelled", expiresAt: NOW - 1 }, false, "cancelled"],
  ])("reads a request %s as %s", (_, over, paid, state) => {
    const { sent } = lists([stored({ id: "r", ...over })], paid ? [paying("r")] : [])
    expect(sent.map((r) => r.state)).toEqual([state])
  })

  it("names the receive that paid a request the account made", () => {
    const { sent } = lists([stored({ id: "r" })], [paying("r")])
    expect(sent[0]?.paidBy?.senderL2Address).toBe("0xada")
  })

  it("lists each direction newest first, leaves out amountless codes and flags non-contacts", () => {
    const { sent, received, nonContact } = lists([
      stored({ id: "old", createdAt: NOW - 3 * HOUR }),
      stored({ id: "new", createdAt: NOW - HOUR }),
      stored({ id: "code", unlisted: true }),
      stored({ id: "ada", direction: "incoming" }),
      stored({ id: "mina", direction: "incoming", contactTag: "mina", createdAt: NOW - HOUR }),
      stored({ id: "minaPaid", direction: "incoming", contactTag: "mina", status: "declined" }),
    ])
    expect(sent.map((r) => r.request.id)).toEqual(["new", "old"])
    expect(received.map((r) => [r.request.id, r.fromNonContact])).toEqual([
      ["mina", true],
      ["ada", false],
      ["minaPaid", true],
    ])
    expect(nonContact).toBe(1)
  })

  it.each([
    [
      "loading",
      { rows: [], hydrated: false, failed: false },
      { complete: false, unavailable: false },
    ],
    ["failed", { rows: [], hydrated: false, failed: true }, { complete: true, unavailable: true }],
  ])("lists no request made to the account while the contacts are %s", (_, contacts, state) => {
    const result = lists(
      [stored({ id: "mine" }), stored({ id: "theirs", direction: "incoming", contactTag: "mina" })],
      [],
      contacts,
    )
    const { sent, received, nonContact, complete, unavailable } = result
    expect([sent.length, received.length, nonContact]).toEqual([1, 0, 0])
    expect({ complete, unavailable }).toEqual(state)
  })
})
