import { describe, expect, it } from "vitest"
import { cardEvents } from "../../../src/flows/card/cardNotifications"
import type { CardOverview } from "../../../src/flows/card/cardOverview"

const NOW = 1_800_000_000_000
const base = (over: Partial<CardOverview>): CardOverview => ({
  application: { status: "issued" },
  vaults: [],
  cards: [{ id: "c1", status: "active", last4: "4821", locked: false, vault: "0xa", issuedAt: 1 }],
  transactions: {},
  decisions: [],
  chain: {},
  l2Seconds: NOW / 1000,
  ...over,
})
const tx = (over: Record<string, unknown>) => ({
  id: "t1",
  status: "pending",
  authTime: NOW / 1000 - 60,
  cents: 2000,
  capturedCents: 0,
  creditedCents: 0,
  shortfallCents: 0,
  merchant: "Taqueria",
  mcc: "5812",
  localAmount: null,
  ...over,
})

describe("card notifications", () => {
  it("reports an approved purchase, a refund and a decline, each under a stable id", () => {
    const o = base({
      transactions: {
        c1: [
          tx({}),
          tx({ id: "t2", status: "refund", creditedCents: 500, merchant: "Uber" }),
        ] as never,
      },
      decisions: [
        {
          request_id: "r1",
          approved: false,
          reason: "per_day_cap",
          amount: 599,
          decided_at: NOW / 1000 - 10,
          txn: null,
        },
      ],
    })
    const events = cardEvents(o, NOW)
    expect(events.map((e) => [e.id, (e.data as { what: string }).what])).toEqual([
      ["card:purchase:t1", "purchase"],
      ["card:refund:t2", "refund"],
      ["card:declined:r1", "declined"],
    ])
    expect(events[2]!.data).toMatchObject({ cents: 599, reason: "per_day_cap" })
    expect(cardEvents(o, NOW).map((e) => e.id)).toEqual(events.map((e) => e.id))
  })

  it("leaves out a fact older than the bell's window", () => {
    const o = base({ transactions: { c1: [tx({ authTime: NOW / 1000 - 3 * 86400 })] as never } })
    expect(cardEvents(o, NOW)).toEqual([])
  })

  it("reports a lock by the Card System and not the user's own lock", () => {
    const system = base({
      cards: [
        {
          id: "c1",
          status: "active",
          last4: "1",
          locked: true,
          lockReason: "independent_withdrawal",
          vault: "0xa",
          issuedAt: 1,
        },
      ],
    })
    expect(cardEvents(system, NOW).map((e) => e.id)).toEqual([
      "card:locked:c1:independent_withdrawal",
    ])
    const own = base({
      cards: [
        {
          id: "c1",
          status: "active",
          last4: "1",
          locked: true,
          lockReason: "user",
          vault: "0xa",
          issuedAt: 1,
        },
      ],
    })
    expect(cardEvents(own, NOW)).toEqual([])
  })

  it("reports an independent withdrawal once it is due, at its payout time", () => {
    const view = (payoutAt: bigint) =>
      ({
        "0xa": { exit: { requested: 10n, paidOut: 0n, payoutAt } },
      } as unknown as CardOverview["chain"])
    const due = cardEvents(base({ chain: view(BigInt(NOW / 1000 - 100)) }), NOW)
    expect(due.map((e) => e.id)).toEqual([`card:exit:0xa:${NOW / 1000 - 100}`])
    expect(due[0]!.at).toBe((NOW / 1000 - 100) * 1000)
    expect(cardEvents(base({ chain: view(BigInt(NOW / 1000 + 100)) }), NOW)).toEqual([])
  })
})
